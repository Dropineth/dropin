import type { Metadata } from "next";
import { CanopyProofLogo } from "../canopyproof/CanopyProofLogo";
import { TreeDesk } from "./TreeDesk";
import styles from "./trees.module.css";

export function treeMetadata(zh: boolean): Metadata {
  const title = zh ? "我的数字森林 · CanopyProof" : "My digital forest · CanopyProof";
  const description = zh ? "查看一美元参与是否开放，凭收据跟踪种植与核验进度。" : "Check availability for a US$1 contribution and follow planting and review using a private receipt.";
  const path = zh ? "/zh/trees" : "/trees";
  return {
    title, description, alternates: { canonical: path, languages: { en: "/trees", "zh-CN": "/zh/trees", "x-default": "/trees" } },
    openGraph: { title, description, url: path, locale: zh ? "zh_CN" : "en_US", images: ["/icon.jpg"] },
    twitter: { card: "summary", title, description, images: ["/icon.jpg"] },
    robots: { index: false, follow: false }, referrer: "no-referrer",
  };
}

export function TreePage({ zh }: { zh: boolean }) {
  const t = (en: string, cn: string) => zh ? cn : en;
  return <div className={styles.root}>
    <header className={styles.bar}>
      <a className={styles.brand} href={zh ? "/zh" : "/"}><CanopyProofLogo size={38} loading="eager" />CanopyProof</a>
      <a href={zh ? "/zh/participation" : "/participation"}>{t("Get involved", "如何参与")}</a>
      <a href="#forest">{t("My forest", "我的森林")}</a>
      <a href={zh ? "/trees" : "/zh/trees"} hrefLang={zh ? "en" : "zh-CN"} lang={zh ? "en" : "zh-CN"}>{t("中文", "EN")}</a>
    </header>
    <main>
      <TreeDesk zh={zh} />
    </main>
    <footer className={styles.bar}>
      <span>CanopyProof · DROPIN</span>
      <a href={zh ? "/zh/trust" : "/trust"}>{t("How evidence is reviewed", "了解证据审核流程")}</a>
    </footer>
  </div>;
}
