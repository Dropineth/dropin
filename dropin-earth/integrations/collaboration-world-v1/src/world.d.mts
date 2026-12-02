export const WORLD_PROFILE: 'canopyproof.collaboration-world.v1';
export const LEVELS: readonly [
  'single_cell', 'organization', 'organ', 'functional_system', 'organism',
  'population', 'ecosystem', 'planet', 'galaxy', 'universe',
];
export const LIMITS: Readonly<Record<string, number>>;

export class WorldValidationError extends Error {
  constructor(code: string, message: string);
  readonly code: string;
}

export type WorldLevel = typeof LEVELS[number];
export type WorldProjection = Readonly<{
  profile: typeof WORLD_PROFILE;
  sourceMode: 'fixture' | 'source_referenced';
  asOf: string;
  authenticated: false;
  executionAuthority: false;
  protocolTruth: false;
  globalCoverage: null;
  nodes: readonly Readonly<{
    id: string;
    scale: WorldLevel;
    representation: 'fixture' | 'source_referenced' | 'conceptual';
    memberBindings: readonly Readonly<{ nodeId: string; caiId: string }>[];
    coverage: Readonly<{ physicalEntityCount: number }>;
    formationStatus: 'none' | 'referenced_unverified';
    unresolvedIssues: readonly Readonly<{
      id: string;
      severity: 'info' | 'warning' | 'critical';
      originNodeIds: readonly string[];
    }>[];
  }>[];
}>;

export function projectWorld(input: unknown): Promise<WorldProjection>;
