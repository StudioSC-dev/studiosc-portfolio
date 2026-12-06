import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getProject, getProjects, getBlogPostsByProject } from "@/lib/mdx";
import { CaseTemplate } from "@/components/case/CaseTemplate";

interface ProjectPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateStaticParams() {
  const projects = await getProjects();
  return projects.map((project) => ({
    slug: project.slug,
  }));
}

export async function generateMetadata({
  params,
}: ProjectPageProps): Promise<Metadata> {
  const { slug } = await params;
  const project = await getProject(slug);

  if (!project) {
    return {
      title: "Project Not Found",
    };
  }

  return {
    title: project.title,
    description: project.description,
  };
}

export default async function ProjectPage({ params }: ProjectPageProps) {
  const { slug } = await params;
  const project = await getProject(slug);

  if (!project) {
    notFound();
  }

  const [projects, posts] = await Promise.all([
    getProjects(),
    getBlogPostsByProject(slug),
  ]);

  return <CaseTemplate project={project} projects={projects} posts={posts} />;
}
