type DebugMethod = (...text: unknown[]) => void;

const noop: DebugMethod = () => {};

const isDebugMode = typeof DEBUG_MODE !== "undefined" && Boolean(DEBUG_MODE);

const log: DebugMethod = isDebugMode
  ? (...text: unknown[]) => {
      console.log(
        "%c[VOT DEBUG]",
        "background: #3700ffff; color: #fff; padding: 5px;",
        ...text,
      );
    }
  : noop;

const warn: DebugMethod = isDebugMode
  ? (...text: unknown[]) => {
      console.warn(
        "%c[VOT DEBUG]",
        "background: #e1ff00ff; color: #fff; padding: 5px;",
        ...text,
      );
    }
  : noop;

const error: DebugMethod = isDebugMode
  ? (...text: unknown[]) => {
      console.error(
        "%c[VOT DEBUG]",
        "background: #F2452D; color: #fff; padding: 5px;",
        ...text,
      );
    }
  : noop;

const debug = { log, warn, error };

export default debug;
