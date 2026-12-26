import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchLabels } from "../../../web/src/lib/label-reader";

/** A camera on a label, "" on none. Each look is a picture of what is in view at that moment. */
let view = "";
interface Picture {
  of: string;
}
const look = (): Picture => ({ of: view });
/** Reading a picture takes a while, during which the camera may move */
const find = async (picture: Picture) => {
  await wait(40);
  return picture.of ? { text: picture.of, other: picture.of.startsWith("other") } : null;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("The picture kept with a scanned label", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    view = "";
  });
  afterEach(() => vi.useRealTimers());

  it("is the one its code was read from, though the camera is on the next bike before the slow server answers", async () => {
    const labels = ["bike-1", "bike-2", "bike-3", "bike-4", "bike-5"];
    const kept: Array<[code: string, picture: string]> = [];
    view = labels[0]!;
    const stop = watchLabels({
      look,
      find,
      onOther: () => undefined,
      onCode: async (text, picture) => {
        view = labels[labels.indexOf(text) + 1] ?? "";
        await wait(3000);
        kept.push([text, picture.of]);
      },
    });
    await vi.advanceTimersByTimeAsync(20_000);
    stop();
    expect(kept).toEqual(labels.map((label) => [label, label]));
  });

  it("stays that one while a question about it waits and other bikes are scanned", async () => {
    let question: { text: string; picture: Picture } | undefined;
    const kept: Array<[code: string, picture: string]> = [];
    view = "asks";
    const stop = watchLabels({
      look,
      find,
      onOther: () => undefined,
      onCode: async (text, picture) => {
        await wait(500);
        if (text === "asks") question = { text, picture };
        else kept.push([text, picture.of]);
      },
    });
    await vi.advanceTimersByTimeAsync(1000);
    for (const label of ["bike-1", "bike-2", ""]) {
      view = label;
      await vi.advanceTimersByTimeAsync(900);
    }
    stop();
    expect(question).toEqual({ text: "asks", picture: { of: "asks" } });
    expect(kept.length).toBeGreaterThanOrEqual(2);
    expect(kept.every(([code, picture]) => code === picture)).toBe(true);
  });

  it("needs two pictures in a row that agree, and stops when told to", async () => {
    const codes: string[] = [];
    const seen = ["bike-1", "bike-2", "bike-1", "", "bike-1", "bike-1"];
    const stop = watchLabels({
      look: () => ({ of: seen.shift() ?? "" }),
      find,
      onOther: () => undefined,
      onCode: async (text) => void codes.push(text),
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(codes).toEqual(["bike-1"]);
    stop();
    seen.push("bike-3", "bike-3");
    await vi.advanceTimersByTimeAsync(2000);
    expect(codes).toEqual(["bike-1"]);
  });

  it("tells once of a barcode of something else that is held in view", async () => {
    const others: string[] = [];
    view = "other-1";
    const stop = watchLabels({ look, find, onOther: (text) => others.push(text), onCode: async () => undefined });
    await vi.advanceTimersByTimeAsync(1500);
    expect(others).toEqual([]);
    await vi.advanceTimersByTimeAsync(8000);
    stop();
    expect(others).toEqual(["other-1"]);
  });
});
