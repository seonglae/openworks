type Period = { kind: string; periodKey: string; machineId: string; bootId: string };
type Mail = { subject: string; send: () => Promise<void> };

export async function sendPeriod(
  period: Period,
  convex: (fn: string, args: Record<string, unknown>) => Promise<unknown>,
  prepare: () => Promise<Mail>,
) {
  const warn = (error: unknown) =>
    console.warn(`[digest] ${period.kind} ${period.periodKey}: ${String(error).slice(0, 200)}`);
  try {
    if ((await convex("digest:claimSend", period)) !== true) return;
  } catch (e) {
    warn(e);
    // The response might have been lost after this boot acquired the claim.
    await convex("digest:releaseClaim", period).catch(warn);
    return;
  }
  let mail: Mail;
  try {
    mail = await prepare();
  } catch (e) {
    warn(e);
    await convex("digest:recordSend", { ...period, error: String(e).slice(0, 500) }).catch(async (error) => {
      warn(error);
      await convex("digest:releaseClaim", period).catch(warn);
    });
    return;
  }
  const marked = await convex("digest:markAttempt", period).catch(warn);
  if (marked !== true) {
    await convex("digest:releaseClaim", period).catch(warn);
    return;
  }
  let error: string | undefined;
  try {
    await mail.send();
  } catch (e) {
    // Avoid writing the MIME payload from an execFile error to logs or Convex.
    error = "Mail command failed. Check mailbox delivery and CLI sign-in.";
    warn(error);
  }
  await convex("digest:recordSend", { ...period, subject: mail.subject, error }).catch(warn);
}
