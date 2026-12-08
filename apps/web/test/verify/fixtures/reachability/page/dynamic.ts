export const view = (): Promise<string> => import("../feature/client").then(({ load }) => load());
