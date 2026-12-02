import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCollaborationDemo } from '../../apps/web/src/data/life/collaboration';
import { lifeMetadata } from '../../apps/web/src/data/life/navigation';

test('the public collaboration demo keeps shared participants and unresolved challenges visible at larger scales', async () => {
  const demo = await loadCollaborationDemo();
  assert.equal(demo.profile, 'canopyproof.collaboration-world.v1');
  assert.equal(demo.scales.length, 10);
  assert.ok(demo.scales.every(scale => scale.nodes.length > 0 && scale.name.zh && scale.name.en));

  const nodes = demo.scales.flatMap(scale => scale.nodes);
  const site = nodes.find(node => node.id === 'site');
  assert.ok(site);
  assert.deepEqual(site.members.map(member => member.en).sort(), ['Collection agent', 'Observation agent', 'Review agent']);
  assert.equal(site.physicalObjects, 3);

  const universe = nodes.find(node => node.id === 'discovery-concept');
  assert.ok(universe?.conceptual);
  assert.deepEqual(universe.issues.map(issue => issue.id).sort(), ['issue:resource-shortage', 'issue:sample-dispute']);
  const challenge = universe.issues.find(issue => issue.id === 'issue:sample-dispute');
  assert.equal(challenge?.severity, 'critical');
  assert.deepEqual(challenge.origins.map(origin => origin.en), ['Observation agent']);
  assert.ok(nodes.find(node => node.id === 'review-unit')?.formationAwaitingReview);
  assert.doesNotMatch(JSON.stringify(demo), /cai:|memberRoot|viewRoot|historyRefs|sourceDigest|authority|https?:/);
});

test('both Agents routes describe the synthetic example and keep their canonical language pair', () => {
  const zh = lifeMetadata('/life/agents', 'agents', 'zh');
  const en = lifeMetadata('/life/agents', 'agents', 'en');
  assert.match(zh.description ?? '', /只读合成示例/);
  assert.match(en.description ?? '', /read-only synthetic example/);
  assert.equal(zh.alternates?.canonical, 'https://canopyproof.org/life/agents');
  assert.equal(en.alternates?.canonical, 'https://canopyproof.org/en/life/agents');
  assert.deepEqual(zh.alternates?.languages, en.alternates?.languages);
});
