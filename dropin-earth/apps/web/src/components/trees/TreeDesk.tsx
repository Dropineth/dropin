"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  checkout, forget, isKey, modes, readReceipt, save, savedReceipts, status,
  type Channel, type Intent, type Mode, type Receipt, type Saved, type Status,
} from "./receipts";
import styles from "./trees.module.css";

type Entry = { saved: Saved; record?: Receipt | null };

export function TreeDesk({ zh }: { zh: boolean }) {
  const t = (en: string, cn: string) => zh ? cn : en;
  const modeLabel = { individual: t("For myself", "个人参与"), gift: t("As a gift", "赠予他人"), brand: t("For a brand", "品牌赞助") };
  const stageLabel = {
    reserved: t("Awaiting payment confirmation", "等待付款确认"), paid: t("Payment received", "已收款"),
    ordered: t("Planting ordered", "已下单种植"), planted: t("Planting reported · awaiting review", "已上报种植，待核验"),
    verified: t("Planting verified", "种植已核验"), closed: t("Lifecycle closed", "生命周期已结案"),
    held: t("On hold · under review", "已暂停，待复核"), expired: t("Reservation expired", "预留已过期"),
  };
  const [mode, setMode] = useState<Mode>("individual");
  const [channel, setChannel] = useState<Channel>("web");
  const [availability, setAvailability] = useState<Status | null>();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [storageFailed, setStorageFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [returned, setReturned] = useState(false);
  const [input, setInput] = useState("");
  const [importError, setImportError] = useState("");
  const [origin, setOrigin] = useState("");
  const generation = useRef(0);
  const submitting = useRef(false);

  const refresh = useCallback(() => {
    const current = ++generation.current;
    setAvailability(undefined);
    void status().catch(() => null).then(result => {
      if (current === generation.current) setAvailability(result);
    });
    try {
      const saved = savedReceipts();
      setStorageFailed(false);
      setEntries(saved.map(item => ({ saved: item })));
      // Keep receipt lookups bounded and discard responses from a previous refresh.
      let cursor = 0;
      async function readNext() {
        while (cursor < saved.length && current === generation.current) {
          const index = cursor++;
          const item = saved[index]!;
          const record = await readReceipt(item.receiptKey).catch(() => null);
          if (current !== generation.current) return;
          setEntries(rows => rows.map((row, i) => i === index ? { saved: item, record } : row));
        }
      }
      for (let i = 0; i < 4; i++) void readNext();
    } catch {
      setEntries([]);
      setStorageFailed(true);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    setOrigin(location.origin);
    const entry = params.get("channel");
    if (entry === "merchant" || entry === "telegram") setChannel(entry);
    if (params.get("tgWebAppStartParam") === "trees") setChannel("telegram");
    const choice = params.get("mode");
    if (choice === "brand" || choice === "gift") setMode(choice);
    // Returning from Stripe is a navigation event only. Status always comes from the ledger.
    setReturned(["return", "cancel"].includes(params.get("checkout") ?? ""));
    refresh();
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    const storageChange = (event: StorageEvent) => {
      if (!event.key || event.key.startsWith("dropin.tree.receipt.")) refresh();
    };
    window.addEventListener("storage", storageChange);
    window.addEventListener("pageshow", restore);
    return () => {
      generation.current++;
      window.removeEventListener("storage", storageChange);
      window.removeEventListener("pageshow", restore);
    };
  }, [refresh]);

  async function start(intent?: Intent) {
    if (submitting.current || !availability?.checkoutEnabled || storageFailed || (!intent && !availability.availableUnits)) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const request = intent ?? { receiptKey: crypto.randomUUID(), mode, channel };
      save(request);
      await checkout(request);
    } catch {
      setError(t("Checkout could not open. Check your forest and retry the same reservation. Payment status may still be pending.",
        "无法打开付款页面。请先查看数字森林，重试同一笔预留，付款状态可能仍待确认。"));
      refresh();
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  async function addReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const receiptKey = input.trim().toLowerCase();
    setImportError("");
    try {
      if (!isKey(receiptKey)) throw new Error("Invalid code");
      await readReceipt(receiptKey);
      if (!savedReceipts().some(item => item.receiptKey === receiptKey)) save({ receiptKey });
      setInput("");
      refresh();
    } catch { setImportError(t("Unable to add receipt. Check the code, connection and browser storage.", "无法添加收据。请检查收据码、网络与浏览器存储权限。")); }
  }

  const enabled = availability?.checkoutEnabled && availability.availableUnits > 0 && !storageFailed;
  const bot = process.env.NEXT_PUBLIC_TREE_TELEGRAM_BOT;
  const path = zh ? "/zh/trees" : "/trees";
  const merchantUrl = origin + path + "?channel=merchant&mode=brand";

  return <>
    <section className={styles.hero}>
      <div className={styles.intro}>
        <p className={styles.eyebrow}>DROPIN &nbsp; / &nbsp; {t("Tree programme", "树木计划")}</p>
        <h1>{t("Support planting.", "支持种植，")}<br /><em>{t("Follow the evidence.", "跟踪每一步。")}</em></h1>
        <p>{t("Contribute US$1 to one restoration unit (REU). Keep a private receipt to follow the order, field report and independent review.",
          "用 1 美元支持一个生态生产单元（REU）。凭私密收据查看种植订单、现场上报和独立核验进度。")}</p>
        <p>{t("No wallet needed. Participation gives no tree ownership, carbon credits, prizes or financial returns.",
          "无需钱包。参与不授予树木所有权、碳信用、奖品或财务收益。")}</p>
      </div>
      <div className={styles.form}>
        <div className={styles.row}><h2>{t("Contribution", "参与金额")}</h2><strong>US$1.00</strong></div>
        <fieldset>
          <legend>{t("Choose a contribution type", "选择参与方式")}</legend>
          {modes.map(value => <label key={value}>
            <input name="mode" type="radio" checked={mode === value} onChange={() => setMode(value)} />
            {modeLabel[value]}
          </label>)}
        </fieldset>
        <p>{mode === "gift" ? t("After payment, send the read-only receipt code privately to your recipient. No personal details needed.", "收款确认后，可私下将只读收据码交给收礼人，无需填写对方资料。")
          : mode === "brand" ? t("Track one sponsorship receipt for your brand. This does not certify a climate or offset claim.", "凭收据跟踪一次品牌赞助。收据不能用于证明气候效益或碳抵消。")
            : t("Your receipt code is saved in this browser. Keep a private copy before clearing your data.", "收据码将保存在此浏览器中。清除数据前请私下备份。")}</p>
        <button type="button" className={styles.primary} disabled={!enabled || busy} onClick={() => void start()}>
          {busy ? t("Opening checkout…", "正在打开付款页面…") : enabled ? t("Continue to Stripe · US$1", "前往 Stripe 付款 · 1 美元") : t("Checkout unavailable", "暂未开放付款")}
        </button>
        <p role="status">{storageFailed ? t("Browser storage is unavailable. Allow storage to save receipts.", "浏览器存储不可用，请允许保存收据。")
          : availability === undefined ? t("Checking availability…", "正在检查可用状态…")
            : !availability ? t("Availability could not be confirmed.", "暂时无法确认可用状态。")
              : !availability.checkoutEnabled ? t("Payments are currently closed.", "付款服务尚未开放。")
                : !availability.availableUnits ? t("No units are available for new reservations.", "暂无可供新预留的单元。")
                  : t("Available units", "当前可用单元") + " · " + availability.availableUnits}</p>
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
    <section className={styles.forest} id="forest">
      <svg className={styles.rings} aria-hidden="true" viewBox="-170 -165 340 330" fill="none" stroke="currentColor">
        {Array.from({ length: 19 }, (_, i) =>
          <path key={i} transform={`rotate(${i * 3}) scale(${.06 + i * .052})`}
            d="M0-146C78-145 154-70 145 13S55 160-25 145S-168 54-149-26S-84-148 0-146Z" />)}
      </svg>
      <div className={styles.row}>
        <h2>{t("My digital forest", "我的数字森林")}</h2>
        <button type="button" onClick={refresh}>{t("Refresh status", "刷新状态")} ↻</button>
      </div>
      <p>{t("This browser saves your receipts. Anyone with a code can check its status. Share it privately.", "此浏览器会保存收据。拥有收据码的人可查看进度，请仅私下分享。")}</p>
      {returned && <p role="status">{t("Check the receipt below for payment confirmation. Refresh if still pending.", "请以下方收据为准确认付款，若仍在等待可刷新状态。")}</p>}
      <ul>
        {entries.map(({ saved, record }) => <li key={saved.receiptKey}>
          <div className={styles.row}>
            <strong>{record ? stageLabel[record.stage] : record === null ? t("Status unavailable", "状态暂时不可用") : t("Checking receipt…", "正在查询收据…")}</strong>
            {record && <time dateTime={record.updatedAt}>{new Date(record.updatedAt).toLocaleString(zh ? "zh-CN" : "en")}</time>}
          </div>
          {record && <p>{modeLabel[record.mode]} · {record.unitId}</p>}
          <div className={styles.row}>
            {"mode" in saved && (record === null || record?.stage === "reserved") &&
              <button type="button" disabled={busy || storageFailed || !availability?.checkoutEnabled} onClick={() => void start(saved)}>
                {t("Resume checkout", "继续原订单付款")}
              </button>}
            <details>
              <summary>{record?.mode === "gift" && ["paid", "ordered", "planted", "verified", "closed"].includes(record.stage)
                ? t("Show gift code", "查看赠礼收据码") : t("Show private code", "查看私密收据码")}</summary>
              <code>{saved.receiptKey}</code>
            </details>
            <button type="button" onClick={() => {
              if (!confirm(t("Remove only from this browser? Save the private code first. This will not cancel an order.", "仅从本浏览器移除？请先备份私密收据码。此操作不会取消订单。"))) return;
              try { forget(saved.receiptKey); refresh(); } catch { setStorageFailed(true); }
            }}>{t("Remove from device", "从设备移除")}</button>
          </div>
        </li>)}
      </ul>
      <form onSubmit={addReceipt} autoComplete="off">
        <label htmlFor="receipt">{t("Add a receipt or gift", "添加收据或赠礼")}</label>
        <div className={styles.row}>
          <input id="receipt" type="password" autoComplete="off" required maxLength={48} value={input}
            onChange={event => setInput(event.target.value)} placeholder={t("Private receipt code", "私密收据码")} />
          <button type="submit">{t("Add to forest", "添加至森林")} +</button>
        </div>
        {importError && <p role="alert">{importError}</p>}
      </form>
    </section>
    <details className={styles.channels}>
      <summary>{t("Merchant and Telegram links", "商户与 Telegram 入口")}</summary>
      <p>{t("Embed this link in your store. Checkout opens separately and private receipt codes stay with the participant.", "将此链接嵌入商店。用户会单独打开参与页，私密收据码由本人保管。")}</p>
      <code>{'<a href="' + merchantUrl.replace("&", "&amp;") + '" target="_blank" rel="noopener noreferrer">' + t("Support planting · US$1", "支持种植 · 1 美元") + '</a>'}</code>
      <p>{t("Use this URL for a Telegram Mini App or bot menu button.", "可将以下网址设为 Telegram 小程序或机器人菜单按钮。")}</p>
      <code>{origin + path + "?channel=telegram"}</code>
      {bot && /^[a-z0-9_]{2,29}bot$/i.test(bot) && <a href={`https://t.me/${bot}?startapp=trees`} rel="noreferrer">{t("Open in Telegram", "在 Telegram 打开")} ↗</a>}
    </details>
  </>;
}
