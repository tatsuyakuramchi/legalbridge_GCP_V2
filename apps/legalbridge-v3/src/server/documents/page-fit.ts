import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

/**
 * 発注書 r7 の 1 ページ目が 1 ページに収まるかを測る（docs/v3-outsourcing-orders.md §6.1・§14）。
 *
 * r7 の 1 ページ目は高さ 262mm の表で組み（下に 6mm の余裕）、署名欄を下端に固定している（クラウドサインの入力枠を座標で置くため）。
 * 表が伸びても 268mm までは 1 ページに収まる（それを超えたら止める）。
 * 中身が多いと表が伸びて署名欄が 2 ページ目へ押し出され、紙の位置がずれる。PDF からは位置を読めないので、
 * 同じ Chromium で本文を開き、印刷の幅（A4 − 左右の余白 = 186mm）で 1 ページ目の表の高さを測る。
 * Chromium のコマンドは DOM を返す（--dump-dom）だけなので、測った値を本文に足したスクリプトで DOM に書き込んで読む。
 */

import { readFit, withMeasure, type PageFit, type PageFitChecker } from "./page-fit-core.js";
export * from "./page-fit-core.js";

export class ChromiumPageFit implements PageFitChecker {
  constructor(private readonly executable = process.env.CHROMIUM_PATH ?? "/usr/bin/chromium-browser") {}

  async firstPage(html: string): Promise<PageFit | null> {
    if (!html.includes("r7-p1")) return null;
    const directory = await mkdtemp(path.join(tmpdir(), "legalbridge-fit-"));
    const htmlPath = path.join(directory, "document.html");
    try {
      await writeFile(htmlPath, withMeasure(html), "utf8");
      const { stdout } = await execute(this.executable, [
        "--headless", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
        "--virtual-time-budget=3000", "--dump-dom", `file://${htmlPath}`
      ], { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });
      return readFit(stdout);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

