import { config } from "../../package.json";
import { getString } from "../utils/locale";
import { getPref, setPref } from "../utils/prefs";
import {
  removeAnnotations,
  transferAnnotations,
  type TransferMode,
  type TransferReport,
} from "../zotero/transfer";
import type { Excerpt } from "../core/types";

const MENU_ID = `${config.addonRef}-item-menu`;

// ------------------------------------------------------------- selection

function pdfAttachments(item: Zotero.Item): Zotero.Item[] {
  return Zotero.Items.get(item.getAttachments()).filter((a) =>
    a.isPDFAttachment(),
  );
}

function annotationCount(item: Zotero.Item) {
  return item.getAnnotations().filter((a) => !a.annotationIsExternal).length;
}

/** PDF attachments the user can choose from, given the selected items */
export function candidatesFor(items: Zotero.Item[]): Zotero.Item[] {
  if (items.length === 2 && items.every((i) => i.isPDFAttachment())) {
    return items;
  }
  if (items.length !== 1) return [];
  const item = items[0];
  if (item.isRegularItem()) return pdfAttachments(item);
  if (item.isPDFAttachment() && item.parentItem) {
    return pdfAttachments(item.parentItem);
  }
  return [];
}

/** Default choice: annotated → most recent other version */
function defaultPair(candidates: Zotero.Item[]): [Zotero.Item, Zotero.Item] {
  const byDate = candidates
    .slice()
    .sort((a, b) => (a.dateAdded < b.dateAdded ? -1 : 1));
  const source = byDate.filter((a) => annotationCount(a) > 0)[0] ?? byDate[0];
  const target = byDate.filter((a) => a !== source).pop()!;
  return [source, target];
}

function describe(item: Zotero.Item) {
  const date = Zotero.Date.sqlToDate(item.dateAdded, true);
  return getString("attachment-description", {
    args: {
      title: item.getField("title") || item.attachmentFilename,
      date: date ? date.toLocaleString() : item.dateAdded,
      count: annotationCount(item),
    },
  });
}

// ------------------------------------------------------------------ menu

export function registerMenu() {
  Zotero.MenuManager.registerMenu({
    menuID: MENU_ID,
    pluginID: config.addonID,
    target: "main/library/item",
    menus: [
      {
        menuType: "submenu",
        l10nID: `${config.addonRef}-menu-submenu`,
        icon: `chrome://${config.addonRef}/content/icons/favicon.png`,
        onShowing: (_event: Event, context: any) => {
          const items: Zotero.Item[] = context.items ?? [];
          const devMode = !!getPref("devMode");
          const single = items.length === 1 && items[0].isPDFAttachment();
          context.setVisible(
            candidatesFor(items).length >= 2 || (devMode && single),
          );
        },
        menus: [
          {
            menuType: "menuitem",
            l10nID: `${config.addonRef}-menu-transfer`,
            onShowing: (_event: Event, context: any) => {
              context.setVisible(
                candidatesFor(context.items ?? []).length >= 2,
              );
            },
            onCommand: (_event: Event, context: any) => {
              openTransferDialog(candidatesFor(context.items ?? []));
            },
          },
          {
            menuType: "menuitem",
            l10nID: `${config.addonRef}-menu-clear`,
            onShowing: (_event: Event, context: any) => {
              const items: Zotero.Item[] = context.items ?? [];
              context.setVisible(
                !!getPref("devMode") &&
                  items.length === 1 &&
                  items[0].isPDFAttachment(),
              );
            },
            onCommand: (_event: Event, context: any) => {
              clearAnnotationsCommand(context.items[0]);
            },
          },
        ],
      },
    ],
  } as any);
}

export function unregisterMenu() {
  Zotero.MenuManager.unregisterMenu(MENU_ID);
}

// ------------------------------------------------------------- commands

async function clearAnnotationsCommand(item: Zotero.Item) {
  const n = annotationCount(item);
  const win = Zotero.getMainWindow();
  const ok = Services.prompt.confirm(
    win as any,
    config.addonName,
    getString("clear-confirm", { args: { count: n, title: describe(item) } }),
  );
  if (!ok) return;
  const removed = await removeAnnotations(item);
  new ztoolkit.ProgressWindow(config.addonName)
    .createLine({
      text: getString("clear-done", { args: { count: removed } }),
      type: "success",
    })
    .show();
}

function option(value: string, label: string, selected: boolean) {
  return {
    tag: "option",
    namespace: "html",
    attributes: { value, ...(selected ? { selected: "selected" } : {}) },
    properties: { textContent: label },
  };
}

function labelCell(text: string, forId: string) {
  return {
    tag: "label",
    namespace: "html",
    attributes: { for: forId },
    properties: { textContent: text },
    styles: { paddingRight: "10px" },
  };
}

function checkboxCell(id: string, bind: string) {
  return {
    tag: "input",
    namespace: "html",
    id,
    attributes: { type: "checkbox", "data-bind": bind, "data-prop": "checked" },
  };
}

export async function openTransferDialog(candidates: Zotero.Item[]) {
  if (candidates.length < 2) return;
  const [source, target] = defaultPair(candidates);
  const devMode = !!getPref("devMode");
  const data: Record<string, any> = {
    source: String(source.id),
    target: String(target.id),
    mode: (getPref("mode") as string) || "move",
    updateNotes: getPref("updateNotes") ?? true,
    tagUncertain: getPref("tagUncertain") ?? true,
    clearTarget: false,
  };
  const select = (id: string, bind: string, selected: Zotero.Item) => ({
    tag: "select",
    namespace: "html",
    id,
    attributes: { "data-bind": bind, "data-prop": "value" },
    styles: { maxWidth: "520px" },
    children: candidates.map((c) =>
      option(String(c.id), describe(c), c === selected),
    ),
  });

  const rows = devMode ? 8 : 7;
  const dialog = new ztoolkit.Dialog(rows, 2)
    .addCell(0, 0, labelCell(getString("dialog-source"), "pu-source"))
    .addCell(0, 1, select("pu-source", "source", source), false)
    .addCell(1, 0, labelCell(getString("dialog-target"), "pu-target"))
    .addCell(1, 1, select("pu-target", "target", target), false)
    .addCell(2, 0, labelCell(getString("dialog-mode"), "pu-mode"))
    .addCell(
      2,
      1,
      {
        tag: "select",
        namespace: "html",
        id: "pu-mode",
        attributes: { "data-bind": "mode", "data-prop": "value" },
        children: [
          option("move", getString("dialog-mode-move"), data.mode === "move"),
          option("copy", getString("dialog-mode-copy"), data.mode === "copy"),
        ],
      },
      false,
    )
    .addCell(3, 0, labelCell(getString("dialog-update-notes"), "pu-notes"))
    .addCell(3, 1, checkboxCell("pu-notes", "updateNotes"), false)
    .addCell(4, 0, labelCell(getString("dialog-tag-uncertain"), "pu-tag"))
    .addCell(4, 1, checkboxCell("pu-tag", "tagUncertain"), false);
  if (devMode) {
    dialog
      .addCell(5, 0, labelCell(getString("dialog-clear-target"), "pu-clear"))
      .addCell(5, 1, checkboxCell("pu-clear", "clearTarget"), false);
  }
  dialog
    .addCell(rows - 1, 0, {
      tag: "p",
      namespace: "html",
      properties: { textContent: getString("dialog-help") },
      styles: { maxWidth: "640px", fontSize: "0.9em", opacity: "0.8" },
    })
    .addButton(getString("dialog-run"), "run")
    .addButton(getString("dialog-cancel"), "cancel")
    .setDialogData(data)
    .open(getString("dialog-title"), {
      centerscreen: true,
      resizable: true,
      fitContent: true,
    });
  await data.unloadLock.promise;
  if (data._lastButtonId !== "run") return;

  const src = Zotero.Items.get(Number(data.source));
  const dst = Zotero.Items.get(Number(data.target));
  if (!src || !dst) return;
  if (src === dst) {
    Zotero.getMainWindow().alert(getString("error-same-attachment"));
    return;
  }
  setPref("mode", data.mode);
  setPref("updateNotes", !!data.updateNotes);
  setPref("tagUncertain", !!data.tagUncertain);
  await runTransfer(src, dst, {
    mode: data.mode as TransferMode,
    updateNotes: !!data.updateNotes,
    tagUncertain: !!data.tagUncertain,
    clearTarget: devMode && !!data.clearTarget,
  });
}

async function runTransfer(
  source: Zotero.Item,
  target: Zotero.Item,
  opts: {
    mode: TransferMode;
    updateNotes: boolean;
    tagUncertain: boolean;
    clearTarget: boolean;
  },
) {
  const popup = new ztoolkit.ProgressWindow(config.addonName, {
    closeOnClick: false,
    closeTime: -1,
  })
    .createLine({ text: getString("progress-start"), progress: 0 })
    .show();
  try {
    const report = await transferAnnotations(source, target, {
      ...opts,
      tagPrefix: (getPref("tagPrefix") as string) || "pdf-update",
      onProgress: (text, progress) => popup.changeLine({ text, progress }),
    });
    popup.close();
    showReport(report);
  } catch (e) {
    Zotero.logError(e as Error);
    popup.changeLine({
      text: `${getString("progress-error")}: ${(e as Error).message}`,
      type: "fail",
      progress: 100,
    });
    popup.startCloseTimer(10000);
  }
}

// ---------------------------------------------------------------- report

const STATUS_ORDER = ["unmatched", "weak", "fuzzy", "skipped", "exact"];

/** "Old: …before **match** after…" */
function excerptLine(label: string, ex?: Excerpt) {
  const span = (text: string, styles: Record<string, string> = {}) => ({
    tag: "span",
    namespace: "html",
    properties: { textContent: text },
    styles,
  });
  const trim = (s: string, n: number, start: boolean) =>
    s.length <= n ? s : start ? "…" + s.slice(-n) : s.slice(0, n) + "…";
  return {
    tag: "div",
    namespace: "html",
    styles: { marginBottom: "3px" },
    children: [
      span(`${label} `, { fontWeight: "bold", opacity: "0.7" }),
      ...(ex
        ? [
            span(trim(ex.before, 60, true) + " ", { opacity: "0.6" }),
            span(ex.match ? trim(ex.match, 300, false) : "∅", {
              fontWeight: "bold",
              background: "rgba(255, 212, 0, 0.35)",
            }),
            span(" " + trim(ex.after, 60, false), { opacity: "0.6" }),
          ]
        : [span("–")]),
    ],
  };
}

function showReport(report: TransferReport) {
  const counts: Record<string, number> = {};
  for (const a of report.annotations) {
    counts[a.status] = (counts[a.status] ?? 0) + 1;
  }
  const summary = STATUS_ORDER.filter((s) => counts[s])
    .map((s) => `${getString(`status-${s}` as any)}: ${counts[s]}`)
    .join(" · ");
  const sorted = report.annotations
    .slice()
    .sort(
      (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status),
    );
  const cell = (text: string, extra: Record<string, string> = {}) => ({
    tag: "td",
    namespace: "html",
    properties: { textContent: text },
    styles: { padding: "2px 6px", verticalAlign: "top", ...extra },
  });
  const short = (s?: string) =>
    s ? (s.length > 140 ? s.slice(0, 140) + "…" : s) : "";
  const table = {
    tag: "table",
    namespace: "html",
    styles: { borderCollapse: "collapse", fontSize: "0.9em" },
    children: [
      {
        tag: "tr",
        namespace: "html",
        children: [
          "report-status",
          "report-type",
          "report-page",
          "report-text",
        ].map((k) => ({
          tag: "th",
          namespace: "html",
          properties: { textContent: getString(k as any) },
          styles: { textAlign: "left", padding: "2px 6px" },
        })),
      },
      ...sorted.map((a) => ({
        tag: "tr",
        namespace: "html",
        styles: { borderTop: "1px solid rgba(128,128,128,0.3)" },
        children: [
          cell(
            getString(`status-${a.status}` as any) +
              (a.status === "skipped"
                ? ""
                : ` (${Math.round(a.score * 100)}%)`),
            {
              whiteSpace: "nowrap",
              color:
                a.status === "exact"
                  ? "green"
                  : a.status === "fuzzy"
                    ? "darkorange"
                    : a.status === "skipped"
                      ? "gray"
                      : "red",
            },
          ),
          cell(a.type),
          cell(`${a.oldPage} → ${a.newPage ?? "–"}`, { whiteSpace: "nowrap" }),
          {
            tag: "td",
            namespace: "html",
            styles: { padding: "2px 6px" },
            children: [
              ...(a.status === "exact" ||
              a.status === "skipped" ||
              !a.oldExcerpt
                ? [
                    {
                      tag: "div",
                      namespace: "html",
                      properties: { textContent: short(a.oldText) },
                    },
                  ]
                : [
                    excerptLine(getString("report-old"), a.oldExcerpt),
                    excerptLine(getString("report-new"), a.newExcerpt),
                  ]),
              ...(a.message
                ? [
                    {
                      tag: "div",
                      namespace: "html",
                      properties: { textContent: a.message },
                      styles: { opacity: "0.6", fontStyle: "italic" },
                    },
                  ]
                : []),
            ],
          },
        ],
      })),
    ],
  };
  const data: Record<string, any> = {};
  new ztoolkit.Dialog(3, 1)
    .addCell(0, 0, {
      tag: "p",
      namespace: "html",
      properties: {
        textContent:
          getString("report-summary", {
            args: {
              count: report.annotations.length,
              notes: report.notesUpdated,
            },
          }) +
          (report.removedFromTarget
            ? " " +
              getString("report-removed", {
                args: { count: report.removedFromTarget },
              })
            : ""),
      },
    })
    .addCell(1, 0, {
      tag: "p",
      namespace: "html",
      properties: { textContent: summary },
    })
    .addCell(2, 0, {
      tag: "div",
      namespace: "html",
      styles: { maxHeight: "60vh", overflow: "auto", maxWidth: "900px" },
      children: [table],
    })
    .addButton(getString("report-open"), "open")
    .addButton(getString("report-close"), "close")
    .setDialogData(data)
    .open(getString("report-title"), {
      centerscreen: true,
      resizable: true,
      fitContent: true,
    });
  data.unloadLock.promise.then(() => {
    if (data._lastButtonId === "open") {
      Zotero.Reader.open(report.target.id);
    }
  });
}
