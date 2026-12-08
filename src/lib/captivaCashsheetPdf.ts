/** Browser-only: PDF.js text extraction (lines rebuilt from y positions) + SHA-256 of the original bytes. */
export async function pdfToText(file: File): Promise<{ text: string; sha: string }> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf.slice(0));
  const sha = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  const pdfjs = await import("pdfjs-dist");
  const worker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = worker;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    // rebuild lines from y positions
    const rows = new Map<number, { x: number; s: string }[]>();
    for (const it of c.items as any[]) {
      if (!("str" in it)) continue;
      const y = Math.round(it.transform[5]);
      rows.set(y, [...(rows.get(y) ?? []), { x: it.transform[4], s: it.str }]);
    }
    pages.push([...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, r]) => r.sort((a, b) => a.x - b.x).map(x => x.s).join(" ")).join("\n"));
  }
  return { text: pages.join("\n"), sha };
}
