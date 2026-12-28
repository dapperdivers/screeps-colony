// What the colony keeps in Memory. Only for `npm run check`: never uploaded.
interface CreepMemory {
  role: string;
  working?: boolean;
  source?: Id<Source>;
  waited?: number;
  idle?: number;
  lent?: { home: string; room: string; source: Id<Source> };
  [key: string]: any;
}

interface Memory {
  stats?: any;
  [key: string]: any;
}
