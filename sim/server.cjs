// The mockup's Screeps server, in one process. The mockup forks the storage, the colony runner and the processor, and
// they exchange hundreds of small messages over local TCP per tick. Here the same modules are loaded side by side and a
// storage request is a function call. The game itself is untouched: the real @screeps/engine, driver and storage run,
// and the colony's code still runs in its own isolate, on its own thread, with its own CPU clock.
const fs = require('fs');
const Module = require('module');
const path = require('path');
const { Console } = require('console');
const { Writable } = require('stream');
const { ScreepsServer } = require('screeps-server-mockup');

// Dependencies of the mockup, at the versions package-lock.json pins.
const common = require('@screeps/common');
const driver = require('@screeps/driver');
const q = require('q');

/**
 * What the other side of a socket would have received. The engine changes the objects it gets, so it must never get
 * the storage's own, and it relies on JSON dropping `undefined`.
 */
function copy(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value + 0 : null; // + 0: JSON writes -0 as 0
  if (typeof value !== 'object') return undefined;
  if (typeof value.toJSON === 'function') return copy(value.toJSON());
  if (Array.isArray(value)) {
    const list = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const item = copy(value[i]);
      list[i] = item === undefined ? null : item;
    }
    return list;
  }
  const result = {};
  for (const key of Object.keys(value)) {
    const item = copy(value[key]);
    if (item !== undefined) result[key] = item;
  }
  return result;
}

// The engine calls require('./_add-fatigue') and the like for every creep in every tick, and Node looks for a package.json
// each time. The files don't change during a run, so each name is looked up once.
let remembering = false;
function rememberPaths() {
  if (remembering) return;
  remembering = true;
  const resolve = Module._resolveFilename;
  const known = new Map();
  Module._resolveFilename = function (request, parent, ...rest) {
    // rest[1] is require.resolve's options, which change the answer. A lookup that throws is not remembered.
    if (!parent || !parent.filename || rest[1] || !request.startsWith('.')) return resolve.call(this, request, parent, ...rest);
    const key = `${parent.filename}\0${request}`;
    if (!known.has(key)) known.set(key, resolve.call(this, request, parent, ...rest));
    return known.get(key);
  };
}

/**
 * Turns the storage's callback methods into one function that answers like RpcClient.request in @screeps/common.
 * @param {Object<string, Function>} methods
 */
function requester(methods) {
  return (method, ...args) => {
    const defer = q.defer();
    methods[method](...args.map((arg) => (arg === undefined ? null : copy(arg))), (error, result) => {
      if (error) defer.reject(copy(error));
      else defer.resolve(copy(result));
    });
    return defer.promise;
  };
}

// Fills in the same db, queue, env and pubsub functions as _connect in @screeps/common/lib/storage.js.
function connectStorage(storage, methods) {
  const request = requester(methods);
  for (const name of common.configManager.config.common.dbCollections) {
    const collection = {
      update: (query, update, params) => request('dbUpdate', name, query, update, params),
      bulk: (operations) => request('dbBulk', name, operations),
      findEx: (query, opts) => request('dbFindEx', name, query, opts),
    };
    for (const method of ['find', 'findOne', 'by', 'clear', 'count', 'ensureIndex', 'removeWhere', 'insert']) {
      collection[method] = (...args) => request('dbRequest', name, method, args);
    }
    storage.db[name] = collection;
  }
  storage.resetAllData = () => request('dbResetAllData');
  for (const method of ['fetch', 'add', 'addMulti', 'markDone', 'whenAllDone', 'reset']) {
    storage.queue[method] = (...args) => request(`queue${method[0].toUpperCase()}${method.slice(1)}`, ...args);
  }
  for (const method of ['get', 'mget', 'set', 'setex', 'expire', 'ttl', 'del', 'hmget', 'hmset', 'hget', 'hset', 'sadd', 'smembers']) {
    storage.env[method] = (...args) => request(`dbEnv${method[0].toUpperCase()}${method.slice(1)}`, ...args);
  }
  storage.pubsub.publish = (...args) => request('publish', ...args);
  storage.pubsub.subscribe = (channel, callback) => {
    methods.subscribe(channel, (message) => callback.call({ channel: message.channel }, copy(message.data)));
  };
  storage._connected = true;
}

/**
 * The engine applies the players' intents in the order they were saved, so which of two creeps gets a tile depends on it.
 * The driver runs two players at once, and first those who used the most CPU time last tick: with two players the order
 * came from the clock, and the raid on map 8 had two scores (#244). So each player's intents are held until all have run,
 * and saved in the order the players were added. The players' code still runs side by side.
 * @param {{saveUserIntents: Function}} driver
 * @param {{whenAllDone: Function}} usersQueue the queue whose end is the end of the players' code in a tick
 * @param {() => PromiseLike<{_id: string}[]>} users all of them, in the order they were added
 */
function saveInOrder(driver, usersQueue, users) {
  const save = driver.saveUserIntents;
  const held = new Map();
  driver.saveUserIntents = (userId, intents) => {
    held.set(String(userId), intents);
    return q.when();
  };
  const allDone = usersQueue.whenAllDone;
  usersQueue.whenAllDone = async (...args) => {
    await allDone.apply(usersQueue, args);
    for (const { _id } of await users()) {
      const id = String(_id);
      if (held.has(id)) await save.call(driver, id, held.get(id));
    }
    held.clear();
  };
}

class InProcessServer extends ScreepsServer {
  // Runs after every tick if it is set. sim/invaders.cjs sets it.
  afterTick = null;
  // The width of the world in rooms, at which distances wrap, where it is not that of the map (FAR in sim/market.cjs).
  worldSize = null;

  async connect() {
    fs.mkdirSync(this.opts.logdir, { recursive: true });
    // The forked processes wrote to log files. Keep the engine's messages out of the simulator's output.
    const log = fs.openSync(path.join(this.opts.logdir, 'engine.log'), 'a');
    const stream = new Writable({ write: (chunk, encoding, done) => { fs.writeSync(log, chunk); done(); } });
    globalThis.console = new Console(stream);

    process.env.DB_PATH = path.join(this.opts.path, 'db.json');
    fs.copyFileSync(path.join(path.dirname(require.resolve('screeps-server-mockup/package.json')), 'assets', 'db.json'), process.env.DB_PATH);
    require('@screeps/storage'); // registers config.storage
    const { storage } = common.configManager.config;
    storage.dbOptions.autosave = false; // the world is thrown away after the run
    await storage.loadDb();
    const methods = {
      ...require('@screeps/storage/lib/db'),
      ...require('@screeps/storage/lib/queue'),
      ...require('@screeps/storage/lib/pubsub').create().methods,
    };
    connectStorage(common.storage, methods);

    // The replay of past ticks, which nothing here shows.
    const history = require('@screeps/driver/lib/history');
    history.saveTick = () => q.when();
    history.upload = () => q.when();
    rememberPaths();

    await driver.connect('main');
    // The driver reads it from the names of the rooms, and again when the runner and the processor connect in start().
    if (this.worldSize) driver.getWorldSize = () => this.worldSize;
    this.usersQueue = await driver.queue.create('users');
    this.roomsQueue = await driver.queue.create('rooms');
    saveInOrder(driver, this.usersQueue, () => common.storage.db.users.find({}));
    this.connected = true;
    return this;
  }

  async start() {
    if (!this.connected) await this.connect();
    // Each of these connects to the driver and starts its loop, like the mockup's forks do.
    const engine = path.dirname(require.resolve('@screeps/engine'));
    require(path.join(engine, 'runner.js'));
    require(path.join(engine, 'processor.js'));
    await driver.updateAccessibleRoomsList();
    await driver.updateRoomStatusData();
    return this;
  }

  async tick() {
    await super.tick();
    if (this.afterTick) await this.afterTick();
    return this;
  }
}

module.exports = { InProcessServer, connectStorage, copy, rememberPaths, saveInOrder };
