import type { FragmentId } from "@/content/range";
import { centralCommand } from "./central-command";
import { formHelper } from "./form-helper";
import { habitTracker } from "./habit-tracker";
import { portfolioSite } from "./portfolio-site";
import { routeChecks } from "./route-checks";
import { tallyandtrace } from "./tallyandtrace";
import { turntable } from "./turntable";
import type { Fragment } from "./types";

/**
 * The fragments built so far, by id. A plate whose fragment is missing here
 * draws only its frame and title.
 */
export const FRAGMENTS: Partial<Record<FragmentId, Fragment>> = {
  "central-command": centralCommand,
  tallyandtrace,
  "habit-tracker": habitTracker,
  "form-helper": formHelper,
  turntable,
  "portfolio-site": portfolioSite,
  "route-checks": routeChecks,
};
