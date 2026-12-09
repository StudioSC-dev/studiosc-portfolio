import type { Metadata } from "next";
import RangeHome from "@/components/home/RangeHome";
import { listProjects } from "@/components/work/projects";
import { getProjects, validateShippedRange } from "@/lib/mdx";

export const metadata: Metadata = {
  title: "StudioSC",
  description:
    "A specialized engineering duo focused on building robust architecture and hardening it through enterprise-grade QA.",
};

export default async function Home() {
  // Fails the build if the project files or the Range are invalid
  await validateShippedRange();
  return <RangeHome projects={listProjects(await getProjects())} />;
}
