import { NextResponse } from "next/server";
import { Resend } from "resend";
import { z } from "zod";
import { render } from "@react-email/render";
import ContactEmail from "@/lib/email";
import { isRateLimited } from "@/lib/rate-limit";

const contactFormSchema = z.object({
  name: z.string().trim().min(2),
  email: z.email({ message: "Invalid email address" }),
  company: z.string().optional(),
  service: z.enum(["full-stack", "qa", "full-cycle"]).optional(),
  projectGoals: z.string().trim().min(10),
  estimatedBudget: z.string().optional(),
  referralSource: z.string().optional(),
  // Honeypot — real users never fill this in. Bots that auto-fill every
  // field will trip it.
  website: z.string().optional(),
});

/**
 * A form that is submitted before the page's script has attached (or with
 * script off) posts form-encoded fields. Those get a small plain page back,
 * never a redirect that could carry the enquiry in a URL.
 */
function plainPage(text: string, status: number) {
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>StudioSC</title></head><body><main>" +
    `<p>${text}</p><p><a href="/contact">Back to the contact page</a></p>` +
    "</main></body></html>";
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

const formField = (data: FormData, key: string) => {
  const value = data.get(key);
  return typeof value === "string" && value !== "" ? value : undefined;
};

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  const isForm =
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data");
  const reply = (
    json: Record<string, unknown>,
    status: number,
    text: string
  ) => (isForm ? plainPage(text, status) : NextResponse.json(json, { status }));
  try {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim();
    if (await isRateLimited(ip ?? "unknown")) {
      return reply(
        { error: "Too many requests. Please try again later." },
        429,
        "Too many requests. Please try again later."
      );
    }

    let body: unknown;
    if (isForm) {
      const data = await request.formData();
      body = {
        name: formField(data, "name"),
        email: formField(data, "email"),
        service: formField(data, "need"),
        projectGoals: formField(data, "message"),
        website: formField(data, "website"),
      };
    } else {
      body = await request.json();
    }
    const validatedData = contactFormSchema.parse(body);

    if (validatedData.website) {
      // Honeypot tripped — pretend success so bots don't adapt.
      return reply(
        { message: "Email sent successfully" },
        200,
        "Thanks. Your message is with us."
      );
    }

    if (!process.env.RESEND_API_KEY) {
      console.error("RESEND_API_KEY is not set");
      return reply(
        { error: "Email service is not configured" },
        500,
        "That didn't send. Go back and try again."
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
      return reply(
        { error: "Failed to send email" },
        500,
        "That didn't send. Go back and try again."
      );
    }

    return reply(
      { message: "Email sent successfully", id: data?.id },
      200,
      "Thanks. Your message is with us."
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return reply(
        { error: "Invalid form data", details: error.issues },
        400,
        "Some details are missing or not valid. Go back and check your name, email and message."
      );
    }

    console.error("Contact form error:", error);
    return reply(
      { error: "Internal server error" },
      500,
      "That didn't send. Go back and try again."
    );
  }
}
