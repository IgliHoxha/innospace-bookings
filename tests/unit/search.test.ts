import { describe, expect, it } from "vitest";
import { foldForSearch } from "@/lib/search";

describe("foldForSearch", () => {
  it.each([
    ["Çelik", "celik"],
    ["çelik", "celik"],
    ["ËNDER", "ender"],
    ["Renée Müller", "renee muller"],
    ["ada+1@Example.com", "ada+1@example.com"],
    ["", ""],
  ])("folds %j to %j", (text, folded) => {
    expect(foldForSearch(text)).toBe(folded);
  });

  it("folds a letter the same whether its accent is joined or separate", () => {
    expect(foldForSearch("Çelik")).toBe(foldForSearch("Çelik"));
  });
});
