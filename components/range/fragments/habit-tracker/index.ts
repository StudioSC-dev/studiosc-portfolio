import { labFragment } from "../lab";
import { Peek } from "./Peek";
import { StatusBar } from "./StatusBar";

/**
 * The pocket habit tracker. The plate and its peek are server components;
 * the interactive phone frame is Demo.tsx, loaded when the plate is picked.
 */
export const CAPTION =
  "A lab demo in a phone frame. Tick a habit; the count and the list answer straight away.";

/** The four habits, in board order. */
export const HABITS = [
  "Drink water",
  "Walk 20 minutes",
  "Read 10 pages",
  "Sleep by 23:00",
] as const;

export const habitTracker = labFragment(
  "habit-tracker",
  { Peek, caption: CAPTION, phoneCaption: CAPTION },
  HABITS,
  StatusBar
);
