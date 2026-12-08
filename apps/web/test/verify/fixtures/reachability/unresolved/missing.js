// JavaScript so the typechecker skips it: the walker must fail closed on this missing module.
// biome-ignore lint/correctness/noUnresolvedImports: the missing module is the fixture.
import { load } from "../feature/missing";

export const view = () => load();
