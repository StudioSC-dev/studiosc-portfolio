import { RANGE_CATEGORIES } from "@/content/range";
import { Opener } from "@/components/range/Opener";
import { Range } from "@/components/range/Range";
import { RangeSwitch } from "@/components/range/RangeSwitch";
import { TwoOfUs } from "@/components/people/TwoOfUs";
import { CountClicks } from "@/components/people/CountClicks";
import { Holly } from "@/components/holly/Holly";
import { ThreeOfUs } from "@/components/holly/ThreeOfUs";

/**
 * The Range home: the opener and the Range, sharing one selection, then "The
 * two of us". Served at /preview/home while `flags.rangeHome` is off
 * (lib/flags.ts).
 */
export default function RangeHome() {
  return (
    <>
      <RangeSwitch
        count={RANGE_CATEGORIES.length}
        ids={RANGE_CATEGORIES.map((category) => category.id)}
      >
        <Opener />
        <Range />
      </RangeSwitch>
      <TwoOfUs boardSection="home/people" />
      <CountClicks />
      <Holly />
      <ThreeOfUs />
    </>
  );
}
