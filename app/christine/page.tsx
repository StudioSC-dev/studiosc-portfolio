import type { Metadata } from "next";
import Profile from "@/components/profile/Profile";
import { PEOPLE } from "@/content/people";

const person = PEOPLE.find((p) => p.id === "christine")!;

export const metadata: Metadata = {
  title: person.name,
  description: `${person.name}, ${person.role}. ${person.fact}.`,
};

export default function Page() {
  return <Profile person={person} />;
}
