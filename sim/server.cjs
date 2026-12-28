// The mockup's Screeps server, in one process. The mockup forks the storage, the colony runner and the processor, and
// they exchange hundreds of small messages over local TCP per tick. Here the same modules are loaded side by side and a
// storage request is a function call. The game itself is untouched: the real @screeps/engine, driver and storage run,
// and the colony's code still runs in its own isolate, on its own thread, with its own CPU clock.
const fs = require('fs');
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
  const json = JSON.stringify(value);
  return json === undefined ? undefined : JSON.parse(json);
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

class InProcessServer extends ScreepsServer {
  // Runs after every tick if it is set. sim/invaders.cjs sets it.
  afterTick = null;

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

    await driver.connect('main');
    this.usersQueue = await driver.queue.create('users');
    this.roomsQueue = await driver.queue.create('rooms');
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

module.exports = { InProcessServer, connectStorage, copy };
