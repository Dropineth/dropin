import Link from 'next/link';
import { loadCollaborationDemo } from '@/data/life/collaboration';
import { lifePath, t, type LifeLocale } from '@/data/life/content';
import styles from './life.module.css';
import demoStyles from './CollaborationDemo.module.css';

const protocols = [
  {
    name: 'CAI',
    purpose: { zh: '身份、能力和委托范围', en: 'Identity, capabilities and delegation' },
    status: { zh: '本例仅展示合成成员。真实账号及授权管理尚未接入。', en: 'This example uses synthetic members. Live accounts and permission management are unavailable.' },
  },
  {
    name: 'AHIN',
    purpose: { zh: '交互、责任与质疑记录', en: 'Interaction, responsibility and challenge records' },
    status: { zh: '只读示例展示质疑来源。未接入经授权的真实交互历史。', en: 'The read-only example traces issues to their sources. Authorized live interaction history is unavailable.' },
  },
  {
    name: 'PoCC',
    purpose: { zh: '独立核验与结果', en: 'Independent verification and verdicts' },
    status: { zh: '待审阅事项保持开放。本站未提供 PoCC 核验结果。', en: 'Items awaiting review remain open. No PoCC verdicts are available here.' },
  },
  {
    name: 'ChainRank',
    purpose: { zh: '按情境分派责任', en: 'Routing responsibility in context' },
    status: { zh: '真实责任分派尚未接入。需要确认授权范围、撤回状态及审阅独立性。', en: 'Live responsibility routing is unavailable. It requires current permission, revocation and reviewer independence checks.' },
  },
];

const severityLabels = {
  info: { zh: '提示', en: 'Information' },
  warning: { zh: '警示', en: 'Warning' },
  critical: { zh: '严重', en: 'Critical' },
};

export async function CollaborationDemo({ locale }: { locale: LifeLocale }) {
  // A runtime projection failure must leave the existing Agents page usable.
  const demo = await loadCollaborationDemo().catch(() => null);
  const copy = (zh: string, en: string) => locale === 'zh' ? zh : en;

  return (
    <section id="collaboration-demo" className={`${styles.container} ${styles.section}`} aria-labelledby="collaboration-title">
      <div className={styles.sectionHeading}>
        <div>
          <p className={styles.eyebrow}>{copy('只读合成示例', 'Read-only synthetic example')}</p>
          <h2 id="collaboration-title">{copy('沿成员与质疑追溯协作', 'Trace members and challenges through a collaboration')}</h2>
          <p>{copy('展开任一层级，查看试点监测与纠错中的共同成员、物理对象和未解决问题。示例来自仓库内的固定数据。', 'Expand any level to inspect shared members, physical objects and open issues in a sample monitoring and correction project. The example uses a fixed dataset bundled with the site.')}</p>
        </div>
      </div>

      {demo ? (
        <div className={demoStyles.example}>
          <p className={demoStyles.source}>
            {copy('示例版本', 'Example version')} <code>{demo.profile}</code> <span aria-hidden="true">·</span> {copy('样例日期', 'Sample date')} <time dateTime={demo.asOf}>{demo.asOf.slice(0, 10)}</time>
          </p>
          <div className={demoStyles.scales}>
            {demo.scales.map(scale => (
              <details key={scale.id} className={demoStyles.scale} data-collaboration-scale={scale.id}>
                <summary>
                  {t(locale, scale.name)}
                  <small>{copy('未解决问题', 'Open issues')} {new Set(scale.nodes.flatMap(node => node.issues.map(issue => issue.id))).size}</small>
                </summary>
                <div className={demoStyles.nodes}>
                  {scale.nodes.map(node => (
                    <article key={node.id} className={demoStyles.node} data-collaboration-node={node.id}>
                      <h3>{t(locale, node.name)}</h3>
                      {node.conceptual && <p className={demoStyles.concept}>{copy('概念层级 · 无实际覆盖范围', 'Conceptual level · No actual coverage')}</p>}
                      <dl>
                        <div>
                          <dt>{copy('去重后的合成 CAI 成员', 'Distinct synthetic CAI members')} ({node.members.length})</dt>
                          <dd>{node.members.map(member => t(locale, member)).join(copy('、', ', '))}</dd>
                        </div>
                        <div>
                          <dt>{copy('关联的合成物理对象', 'Linked synthetic physical objects')}</dt>
                          <dd>{node.physicalObjects}</dd>
                        </div>
                        {node.formationAwaitingReview && <div>
                          <dt>{copy('组织成立依据', 'Formation references')}</dt>
                          <dd>{copy('待独立审阅', 'Awaiting independent review')}</dd>
                        </div>}
                      </dl>
                      <h4>{copy('未解决问题', 'Open issues')} ({node.issues.length})</h4>
                      {node.issues.length === 0 ? (
                        <p>{copy('此示例的这一节点无未解决问题。', 'No open issues for this node in the sample.')}</p>
                      ) : (
                        <ul>{node.issues.map(issue => (
                          <li key={issue.id} data-collaboration-issue={issue.id}>
                            <strong>{t(locale, severityLabels[issue.severity])}</strong> · {t(locale, issue.name)}
                            <small>{copy('来源', 'From')} {issue.origins.map(origin => t(locale, origin)).join(copy('、', ', '))}</small>
                          </li>
                        ))}</ul>
                      )}
                    </article>
                  ))}
                </div>
              </details>
            ))}
          </div>
        </div>
      ) : <p className={styles.notice}>{copy('暂时无法显示协作示例。真实协作状态仍未核验。', 'The collaboration example is unavailable. Live collaboration status remains unverified.')}</p>}

      <div className={demoStyles.protocols} aria-labelledby="collaboration-requirements">
        <h3 id="collaboration-requirements">{copy('真实协作接入状态', 'Live collaboration status')}</h3>
        <dl>{protocols.map(protocol => (
          <div key={protocol.name}>
            <dt><strong>{protocol.name}</strong> {t(locale, protocol.purpose)}</dt>
            <dd>{t(locale, protocol.status)}</dd>
          </div>
        ))}</dl>
        <Link className={styles.textLink} href={lifePath(locale, '/life/trust')}>
          {copy('查看授权、撤回与纠错说明', 'Read about permission, withdrawal and correction')}
        </Link>
      </div>
    </section>
  );
}
