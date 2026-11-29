// Squad 75 — "notify" Edge Function
// @ts-nocheck
// Sends web push notifications. Called only by the database (new posts, test button, 9 PM / 11 PM reminders).
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});
webpush.setVapidDetails(
  Deno.env.get('VAPID_SUBJECT') ?? 'mailto:squad75@example.com',
  Deno.env.get('VAPID_PUBLIC_KEY')!,
  Deno.env.get('VAPID_PRIVATE_KEY')!,
);
const SECRET = Deno.env.get('NOTIFY_SECRET')!;

type Payload = { title: string; body: string; url: string; tag: string };

async function sendTo(memberIds: string[], payload: Payload): Promise<number> {
  if (!memberIds.length) return 0;
  const { data: subs, error } = await db.from('push_subscriptions').select('*').in('member_id', memberIds);
  if (error) { console.error('subs query failed', error); return 0; }
  let sent = 0;
  await Promise.all((subs ?? []).map(async (s) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 6 * 3600, urgency: 'high' },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await db.from('push_subscriptions').delete().eq('endpoint', s.endpoint); // phone unsubscribed
      else console.error('push failed', code, (e as { body?: string }).body);
    }
  }));
  return sent;
}

async function onPost(postId: string) {
  const { data: post } = await db.from('posts').select('id, member_id, caption, image_path').eq('id', postId).single();
  if (!post) return 0;
  const [{ data: author }, { data: others }] = await Promise.all([
    db.from('members').select('display_name').eq('id', post.member_id).single(),
    db.from('members').select('id').neq('id', post.member_id),
  ]);
  const kind = !post.image_path ? '' : /\.(mp4|mov|webm|m4v)$/i.test(post.image_path) ? ' a video' : ' a photo';
  return sendTo((others ?? []).map((o) => o.id), {
    title: `${author?.display_name ?? 'Someone'} posted${kind}`,
    body: post.caption ? String(post.caption).slice(0, 160) : 'Tap to see it.',
    url: './?tab=posts',
    tag: `post-${post.id}`,
  });
}

async function onReminder(final: boolean) {
  const { data: pending, error } = await db.rpc('squad_pending_today');
  if (error) { console.error('pending query failed', error); return 0; }
  let sent = 0;
  for (const p of pending ?? []) {
    const missing: string[] = p.missing ?? [];
    if (!missing.length) continue;
    const list = missing.slice(0, 3).join(' · ') + (missing.length > 3 ? ` +${missing.length - 3} more` : '');
    sent += await sendTo([p.member_id], {
      title: final ? "Last call. Don't be a lazy fuck." : "Don't be a lazy fuck 😤",
      body: final ? `1 hour left. Still not done: ${list}` : `${missing.length} left today: ${list}`,
      url: './?tab=today',
      tag: 'reminder',
    });
  }
  return sent;
}

Deno.serve(async (req) => {
  if (req.headers.get('x-notify-secret') !== SECRET) return new Response('forbidden', { status: 403 });
  const msg = await req.json().catch(() => ({}));
  let sent = 0;
  if (msg.type === 'post') sent = await onPost(msg.post_id);
  else if (msg.type === 'reminder') sent = await onReminder(!!msg.final);
  else if (msg.type === 'test') {
    sent = await sendTo([msg.member_id], {
      title: 'Notifications are on ✅',
      body: "You'll hear when the squad posts, and when you're slacking.",
      url: './',
      tag: 'test',
    });
  }
  return Response.json({ ok: true, sent });
});