import type { ProductionDependencies } from "../../types/bus-prod-types.ts";
export const prodDeps: ProductionDependencies = {
  redis: null,
};

export function setProdDeps(deps: Partial<ProductionDependencies>) {
  Object.assign(prodDeps, deps);
}
