import { RANGE_CATEGORIES } from "@/content/range";
import { Opener } from "@/components/range/Opener";
import { Range } from "@/components/range/Range";
import { RangeSwitch } from "@/components/range/RangeSwitch";
import { TwoOfUs } from "@/components/people/TwoOfUs";
import { Holly } from "@/components/holly/Holly";
import { ThreeOfUs } from "@/components/holly/ThreeOfUs";
import type { ListedProject } from "@/components/work/projects";
import { ContactCall } from "./ContactCall";
import { ProjectList } from "./ProjectList";
import { Writing } from "./Writing";

/**
 * The home, in the board's order: the opener and the Range, sharing one
 * selection, then "The two of us", Holly, the photo of the three of us,
 * Writing, Every project and the contact call. Served at / (lib/flags.ts).
 */
export default function RangeHome({ projects }: { projects: ListedProject[] }) {
  return (
    <>
      <RangeSwitch
        count={RANGE_CATEGORIES.length}
        names={RANGE_CATEGORIES.map((category) => `tab-${category.id}`)}
      >
        <Opener />
        <Range />
      </RangeSwitch>
      <TwoOfUs boardSection="home/people" />
      <Holly />
      <ThreeOfUs />
      <Writing />
      <ProjectList projects={projects} />
      <ContactCall section="home/contact" seth="#seth" christine="#christine" />
    </>
  );
}
