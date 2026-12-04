import { NextResponse } from "next/server";
import { Resend } from "resend";
import { z } from "zod";
import { render } from "@react-email/render";
import ContactEmail from "@/lib/email";
import { isRateLimited } from "@/lib/rate-limit";

const contactFormSchema = z.object({
  name: z.string().min(2),
  email: z.email({ message: "Invalid email address" }),
  company: z.string().optional(),
  service: z.enum(["full-stack", "qa", "full-cycle"]).optional(),
  projectGoals: z.string().min(10),
  estimatedBudget: z.string().optional(),
  referralSource: z.string().optional(),
  // Honeypot — real users never fill this in. Bots that auto-fill every
  // field will trip it.
  website: z.string().optional(),
});

export async function POST(request: Request) {
  try {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim();
    if (await isRateLimited(ip ?? "unknown")) {
      return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429 }
      );
    }

    const body = await request.json();
    const validatedData = contactFormSchema.parse(body);

    if (validatedData.website) {
      // Honeypot tripped — pretend success so bots don't adapt.
      return NextResponse.json({ message: "Email sent successfully" });
    }

    if (!process.env.RESEND_API_KEY) {
      console.error("RESEND_API_KEY is not set");
      return NextResponse.json(
        { error: "Email service is not configured" },
        { status: 500 }
      );
    }

    const resend = new Resend(process.env.RESEND_API_KEY);

    const serviceLabels: Record<string, string> = {
      "full-stack": "Build something new",
      qa: "Test something you already have",
      "full-cycle": "Both",
    };

    const emailHtml = await render(
      ContactEmail({
        name: validatedData.name,
        email: validatedData.email,
        company: validatedData.company || "Not provided",
        service: validatedData.service
          ? serviceLabels[validatedData.service]
          : "Not specified",
        projectGoals: validatedData.projectGoals,
        estimatedBudget: validatedData.estimatedBudget || "Not provided",
        referralSource: validatedData.referralSource || "Not provided",
      })
    );

    const { data, error } = await resend.emails.send({
      from: "StudioSC <hello@studiosc.dev>",
      to: ["hello@studiosc.dev"],
      replyTo: [validatedData.email],
      subject: `New Contact Form Submission from ${validatedData.name}`,
      html: emailHtml,
    });

    if (error) {
      console.error("Resend error:", error);
      return NextResponse.json(
        { error: "Failed to send email" },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { message: "Email sent successfully", id: data?.id },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: "Invalid form data", details: error.issues },
        { status: 400 }
      );
    }

    console.error("Contact form error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
