import { z } from "zod";

export const checkedDay = z.object({
  day: z.iso.date(),
  kind: z.enum(["生效", "预计生效", "征求意见截止", "公示截止", "活动截止", "报名截止"]),
  action: z.string().trim().min(1),
});

export type ReviewDate = z.infer<typeof checkedDay>;

export const jdAmendment = z.object({
  url: z.string().regex(/^https:\/\/learn-jdm\.jd\.com\/knowledge\/rule\/detail\?ruleId=\d+$/u),
  title: z.string().trim().min(1),
  effectiveDay: z.iso.date(),
});

export type JdAmendment = z.infer<typeof jdAmendment>;
