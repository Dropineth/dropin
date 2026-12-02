import { createWorldFixture } from '../../../../../integrations/collaboration-world-v1/src/fixtures.mjs';
import { LEVELS, projectWorld } from '../../../../../integrations/collaboration-world-v1/src/world.mjs';
import type { Bilingual } from './content';

const scaleNames = {
  single_cell: { zh: '单个数字分身', en: 'Individual digital agent' },
  organization: { zh: '协作小组', en: 'Team' },
  organ: { zh: '职能单元', en: 'Functional unit' },
  functional_system: { zh: '职能系统', en: 'Functional system' },
  organism: { zh: '站点', en: 'Site' },
  population: { zh: '站点群', en: 'Group of sites' },
  ecosystem: { zh: '生态系统', en: 'Ecosystem' },
  planet: { zh: '行星', en: 'Planet' },
  galaxy: { zh: '星系', en: 'Galaxy' },
  universe: { zh: '宇宙', en: 'Universe' },
} satisfies Record<typeof LEVELS[number], Bilingual>;

const nodeNames: Partial<Record<string, Bilingual>> = {
  observer: { zh: '观测助手', en: 'Observation agent' },
  verifier: { zh: '审阅助手', en: 'Review agent' },
  collector: { zh: '采集助手', en: 'Collection agent' },
  'observing-team': { zh: '观测小组', en: 'Observation team' },
  'review-unit': { zh: '审阅单元', en: 'Review unit' },
  'monitoring-system': { zh: '监测系统', en: 'Monitoring system' },
  'correction-team': { zh: '纠错小组', en: 'Correction team' },
  'correction-unit': { zh: '纠错单元', en: 'Correction unit' },
  'correction-system': { zh: '纠错系统', en: 'Correction system' },
  site: { zh: '试点站点', en: 'Pilot site' },
  sites: { zh: '试点站点群', en: 'Pilot sites' },
  ecology: { zh: '生态协作', en: 'Ecological collaboration' },
  'earth-domain': { zh: '地球协作域', en: 'Earth collaboration domain' },
  'federation-concept': { zh: '联邦概念', en: 'Federation concept' },
  'discovery-concept': { zh: '发现概念', en: 'Discovery concept' },
};

const issueNames: Partial<Record<string, Bilingual>> = {
  'issue:sample-dispute': { zh: '观测结果存在待处理的质疑', en: 'An observation challenge remains open' },
  'issue:resource-shortage': { zh: '共享资源存在限制', en: 'A shared resource is constrained' },
};

function localizedLabel(names: Partial<Record<string, Bilingual>>, id: string): Bilingual {
  const label = Object.hasOwn(names, id) ? names[id] : undefined;
  if (!label) throw new Error('A collaboration example is missing its public label.');
  return label;
}

// The public demo admits only the bundled fixture. A future authenticated adapter
// needs its own authorization and publication boundary before exposing any data.
export async function loadCollaborationDemo() {
  const world = await projectWorld(await createWorldFixture());
  if (world.sourceMode !== 'fixture' || world.authenticated || world.executionAuthority || world.protocolTruth || world.globalCoverage !== null) {
    throw new Error('Collaboration example is outside the public fixture boundary.');
  }

  return {
    profile: world.profile,
    asOf: world.asOf,
    scales: LEVELS.map(scale => ({
      id: scale,
      name: scaleNames[scale],
      nodes: world.nodes.filter(node => node.scale === scale).map(node => ({
        id: node.id,
        name: localizedLabel(nodeNames, node.id),
        conceptual: node.representation === 'conceptual',
        members: node.memberBindings.map(binding => localizedLabel(nodeNames, binding.nodeId)),
        physicalObjects: node.coverage.physicalEntityCount,
        formationAwaitingReview: node.formationStatus === 'referenced_unverified',
        issues: node.unresolvedIssues.map(issue => ({
          id: issue.id,
          name: localizedLabel(issueNames, issue.id),
          severity: issue.severity,
          origins: issue.originNodeIds.map(id => localizedLabel(nodeNames, id)),
        })),
      })),
    })),
  };
}
