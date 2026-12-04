import { redirect } from "next/navigation";

export default async function BookingPage({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string }>;
}) {
  const { branch } = await searchParams;
  if (branch && branch.trim()) {
    redirect(`/kiosk?branch=${encodeURIComponent(branch.trim())}`);
  }
  redirect("/kiosk");
}
