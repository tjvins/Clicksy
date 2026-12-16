import { describe, expect, it } from "vitest";
import { createStudioData } from "../src/tools/data";
import { runTool, TOOLS } from "../src/tools/registry";

describe("briefing with only a job tracker", () => {
  it("lists the upcoming shoot from the job tracker, as the schedule tools do", () => {
    const data = createStudioData();
    data.projects.push({
      clientName: "TechNova Corp Event", bookingRef: null, shootDate: "2026-12-18", backup: null, selection: null, editing: null,
      albumDesign: null, approval: null, printing: null, delivery: null, approvalSentDate: null, promisedDate: null, deliveredDate: null,
    });
    const tool = TOOLS.find((candidate) => candidate.name === "getDailyBriefing");
    if (!tool) throw new Error("getDailyBriefing is not registered");
    const result = runTool(tool, data, {}, { today: "2026-12-16" }).result as { upcomingShoots: { clientName: string }[] | null };
    expect(result.upcomingShoots?.map((shoot) => shoot.clientName)).toEqual(["TechNova Corp Event"]);
  });
});
