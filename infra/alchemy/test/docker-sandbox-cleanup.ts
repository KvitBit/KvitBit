import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { runCommand } from "./process-fixture";

export const postgresRoleSandboxOwnerLabel = "kvitbit.test.pg-roles-owner-pid";

const whitespacePattern = /\s+/;

export const ownerLabelArg = (pid: number = process.pid): string =>
  `${postgresRoleSandboxOwnerLabel}=${pid}`;

export const dockerRmArgs = (containers: ReadonlyArray<string>): ReadonlyArray<string> => [
  "rm",
  "--force",
  "--volumes",
  ...containers,
];

/**
 * Picks containers whose owning test process is no longer alive from `docker ps`
 * lines of `<container id> <owner pid>`.
 */
export const abandonedContainers = (input: {
  readonly dockerPsOutput: string;
  readonly isRunning: (pid: number) => boolean;
}): ReadonlyArray<string> =>
  Arr.flatMap(Str.split("\n")(input.dockerPsOutput), (line) => {
    const trimmed = Str.trim(line);
    if (trimmed === "") return [];
    const [container, owner] = Str.split(whitespacePattern)(trimmed);
    if (container === "") return [];
    const pid = Number(owner);
    return Number.isInteger(pid) && pid > 0 && input.isRunning(pid) ? [] : [container];
  });

export const isProcessRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export type DockerRunner = (
  args: ReadonlyArray<string>,
) => Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;

const defaultDockerRunner: DockerRunner = (args) => runCommand({ command: ["docker", ...args] });

const removeContainersEffect = Effect.fn("removeContainers")(function* (input: {
  readonly containers: ReadonlyArray<string>;
  readonly runDocker?: DockerRunner;
}) {
  if (input.containers.length === 0) return;
  const runDocker = input.runDocker ?? defaultDockerRunner;
  yield* Effect.promise(() => runDocker(dockerRmArgs(input.containers)));
});

export const removeContainers = (input: {
  readonly containers: ReadonlyArray<string>;
  readonly runDocker?: DockerRunner;
}): Promise<void> => Effect.runPromise(removeContainersEffect(input));

const reapAbandonedContainersEffect = Effect.fn("reapAbandonedContainers")(function* (options?: {
  readonly runDocker?: DockerRunner;
  readonly isRunning?: (pid: number) => boolean;
}) {
  const runDocker = options?.runDocker ?? defaultDockerRunner;
  const isRunning = options?.isRunning ?? isProcessRunning;
  const listed = yield* Effect.promise(() =>
    runDocker([
      "ps",
      "--all",
      "--filter",
      `label=${postgresRoleSandboxOwnerLabel}`,
      "--format",
      `{{.ID}} {{.Label "${postgresRoleSandboxOwnerLabel}"}}`,
    ]),
  );
  const empty: ReadonlyArray<string> = [];
  if (listed.exitCode !== 0) return empty;
  const stale = abandonedContainers({ dockerPsOutput: listed.stdout, isRunning });
  yield* removeContainersEffect({ containers: stale, runDocker });
  return stale;
});

export const reapAbandonedContainers = (options?: {
  readonly runDocker?: DockerRunner;
  readonly isRunning?: (pid: number) => boolean;
}): Promise<ReadonlyArray<string>> => Effect.runPromise(reapAbandonedContainersEffect(options));

export interface ContainerCleanupRegistry {
  readonly track: (container: string) => void;
  readonly untrack: (container: string) => void;
  readonly cleanupAll: () => Promise<void>;
  readonly installSignalHandlers: () => void;
  readonly activeCount: () => number;
}

export const createContainerCleanupRegistry = (options?: {
  readonly runDocker?: DockerRunner;
  readonly onSignalExit?: (code: number) => void;
}): ContainerCleanupRegistry => {
  const runDocker = options?.runDocker ?? defaultDockerRunner;
  const onSignalExit = options?.onSignalExit ?? ((code: number) => process.exit(code));
  const active = new Set<string>();
  let handlersInstalled = false;

  const drainActive = (): ReadonlyArray<string> => {
    const containers = [...active];
    active.clear();
    return containers;
  };

  const cleanupAll = (): Promise<void> =>
    removeContainers({ containers: drainActive(), runDocker });

  const installSignalHandlers = (): void => {
    if (handlersInstalled) return;
    handlersInstalled = true;

    const handleSignal = (signal: NodeJS.Signals, code: number) => {
      process.once(signal, () => {
        Effect.runFork(
          removeContainersEffect({ containers: drainActive(), runDocker }).pipe(
            Effect.ensuring(Effect.sync(() => onSignalExit(code))),
          ),
        );
      });
    };

    handleSignal("SIGINT", 130);
    handleSignal("SIGTERM", 143);
  };

  return {
    track: (container) => {
      active.add(container);
    },
    untrack: (container) => {
      active.delete(container);
    },
    cleanupAll,
    installSignalHandlers,
    activeCount: () => active.size,
  };
};
