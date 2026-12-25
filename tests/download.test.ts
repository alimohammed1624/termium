import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { freeName, safeFileName } from "../src/app";

describe("download names", () => {
  test("suggested names are made safe", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("..\\..\\boot.ini")).toBe("boot.ini");
    expect(safeFileName(".bashrc")).toBe("bashrc");
    expect(safeFileName("a\x1b[31mb.txt")).toBe("a[31mb.txt");
    expect(safeFileName("")).toBe("download");
  });

  test("existing files are never replaced", () => {
    const dir = mkdtempSync(join(tmpdir(), "termium-test-"));
    try {
      // Each call claims its file, so repeated calls never return the same path.
      expect(freeName(dir, "report.pdf")).toBe(join(dir, "report.pdf"));
      expect(freeName(dir, "report.pdf")).toBe(join(dir, "report (1).pdf"));
      expect(freeName(dir, "report.pdf")).toBe(join(dir, "report (2).pdf"));
      writeFileSync(join(dir, "archive"), "x");
      expect(freeName(dir, "archive")).toBe(join(dir, "archive (1)"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("names too long for the file system are shortened, keeping the extension", () => {
    const dir = mkdtempSync(join(tmpdir(), "termium-test-"));
    try {
      const claim = (name: string) => basename(freeName(dir, name));
      const long = "x".repeat(251) + ".txt";
      expect(claim(long)).toBe(long);
      expect(claim(long)).toBe("x".repeat(247) + " (1).txt");
      expect(claim(long)).toBe("x".repeat(247) + " (2).txt");
      // Bytes count, not characters, and none is cut in half.
      const wide = "漢".repeat(83) + ".pdf";
      expect(claim(wide)).toBe(wide);
      expect(claim(wide)).toBe("漢".repeat(82) + " (1).pdf");
      expect(claim("😀".repeat(70) + ".png")).toBe("😀".repeat(62) + ".png");
      const dotted = "a." + "y".repeat(253);
      expect(claim(dotted)).toBe(dotted);
      expect(claim(dotted)).toBe("a." + "y".repeat(249) + " (1)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
