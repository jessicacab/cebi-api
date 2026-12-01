// Puts creators' pieces back to "to do", so you can test sending content
// from Studio again. Approved creators stay approved; what they sent, the
// caption, the review (approved, changes asked) and where it was posted (Cebi,
// platforms) are cleared, and those creators are no longer marked paid.
//
// Posts still waiting at Zernio or bundle.social (scheduled, not out yet) are
// cancelled there first, so they don't go out later. Posts already live on
// TikTok or Instagram stay live: delete those in the app itself.
//
// It writes to the database in DATABASE_URL (your .env), so only run it
// against a development database. Without --yes it only shows what it would do.
//
//   npm run reset:deliverables                       preview, every piece that was sent
//   npm run reset:deliverables -- --yes              do it
//   npm run reset:deliverables -- --campaign <id> --yes    one campaign only
//   npm run reset:deliverables -- --creator <handle> --yes one creator only (handle without "@")
//   npm run reset:deliverables -- --studio --yes     also forget Studio's video jobs for those pieces
//   npm run reset:deliverables -- --keep-paid --yes  keep "paid" on the creators

import 'dotenv/config';
import pg from 'pg';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const apply = flag('--yes');
const campaignId = value('--campaign');
const handle = value('--creator')?.replace(/^@+/, '').toLowerCase();

if (process.env.NODE_ENV === 'production') {
  console.log('NODE_ENV is production: this script only runs against development data.');
  process.exit(1);
}

// Pieces that were sent, reviewed or posted (anything not plain "to do").
const where = [`(d.status <> 'TODO' OR d.content_url IS NOT NULL OR EXISTS (SELECT 1 FROM piece_posts p WHERE p.piece_id = d.id))`];
const params = [];
if (campaignId) {
  params.push(campaignId);
  where.push(`d.campaign_id = $${params.length}`);
}
if (handle) {
  params.push(handle);
  where.push(`cp.handle = $${params.length}`);
}

/** Cancels a post that hasn't gone out yet at the provider that holds it. */
const cancelAtProvider = async (provider, postId) => {
  if (provider === 'zernio' && process.env.ZERNIO_API_KEY) {
    const url = `${(process.env.ZERNIO_API_URL || 'https://zernio.com/api').replace(/\/+$/, '')}/v1/posts/${encodeURIComponent(postId)}`;
    const res = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${process.env.ZERNIO_API_KEY}` } });
    return res.ok || res.status === 404;
  }
  if (provider === 'bundle' && process.env.BUNDLE_SOCIAL_API_KEY) {
    const url = `${(process.env.BUNDLE_SOCIAL_API_URL || 'https://api.bundle.social').replace(/\/+$/, '')}/api/v1/post/${encodeURIComponent(postId)}`;
    const res = await fetch(url, { method: 'DELETE', headers: { 'x-api-key': process.env.BUNDLE_SOCIAL_API_KEY } });
    return res.ok || res.status === 404;
  }
  return false;
};

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

try {
  const { rows } = await client.query(
    `SELECT d.id, d.application_id, d.status,
            (SELECT json_agg(json_build_object('destination', p.destination, 'status', p.status, 'providerPostId', p.provider_post_id, 'scheduledFor', p.scheduled_for))
               FROM piece_posts p WHERE p.piece_id = d.id) AS posts,
            c.title AS campaign, cp.handle, cp.social_provider
       FROM creator_deliverables d
       JOIN campaigns c ON c.id = d.campaign_id
       JOIN campaign_applications a ON a.id = d.application_id
       LEFT JOIN creator_profiles cp ON cp.user_id = a.creator_id
      WHERE ${where.join(' AND ')}
      ORDER BY c.title, cp.handle`,
    params,
  );

  if (!rows.length) {
    console.log('Nothing to reset: no piece was sent yet' + (campaignId || handle ? ' for that filter.' : '.'));
    process.exit(0);
  }

  // What it will touch, grouped by campaign and creator.
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.campaign}  ·  @${r.handle ?? 'unknown'}`;
    const posts = (r.posts ?? []).map((p) => `${p.destination} ${p.status}`).join(', ');
    groups.set(key, [...(groups.get(key) ?? []), `${r.status}${posts ? ` (posts: ${posts})` : ''}`]);
  }
  console.log(`${apply ? 'Resetting' : 'Would reset'} ${rows.length} piece(s):`);
  for (const [key, states] of groups) console.log(`  ${key}: ${states.join(', ')}`);

  const allPosts = rows.flatMap((r) => (r.posts ?? []).map((p) => ({ ...p, provider: r.social_provider })));
  const waiting = allPosts.filter(
    (p) => p.providerPostId && (p.status === 'SCHEDULED' || p.status === 'PUBLISHING') && new Date(p.scheduledFor) > new Date(),
  );
  const live = allPosts.filter((p) => p.destination !== 'CEBI' && p.status === 'POSTED');
  if (waiting.length) console.log(`${apply ? 'Cancelling' : 'Would cancel'} ${waiting.length} scheduled post(s) at the provider.`);
  if (live.length) console.log(`${live.length} post(s) are already live on the platform. They stay there; delete them in the app if you want.`);

  if (!apply) {
    console.log('\nNothing changed. Add --yes to do it.');
    process.exit(0);
  }

  for (const p of waiting) {
    const ok = await cancelAtProvider(p.provider, p.providerPostId).catch(() => false);
    if (!ok) console.log(`  Couldn't cancel post ${p.providerPostId} (${p.provider ?? 'unknown provider'}). Cancel it in that dashboard.`);
  }

  const ids = rows.map((r) => r.id);
  await client.query('BEGIN');
  await client.query(
    `UPDATE creator_deliverables
        SET status = 'TODO', content_url = NULL, caption = NULL, original_url = NULL, ai_enhanced = false,
            submitted_at = NULL, first_submitted_at = NULL, feedback = NULL, revisions_used = 0, approved_at = NULL,
            updated_at = now()
      WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  // Cebi (Watch) and platform posts go with it.
  await client.query(`DELETE FROM piece_posts WHERE piece_id = ANY($1::uuid[])`, [ids]);
  if (!flag('--keep-paid')) {
    await client.query(`UPDATE campaign_applications SET paid_at = NULL, updated_at = now() WHERE id = ANY($1::uuid[])`, [
      [...new Set(rows.map((r) => r.application_id))],
    ]);
  }
  if (flag('--studio')) {
    const { rowCount } = await client.query(`DELETE FROM media_jobs WHERE piece_id = ANY($1::uuid[])`, [ids]);
    console.log(`Removed ${rowCount} Studio video job(s).`);
  }
  await client.query('COMMIT');
  console.log(`Done: ${rows.length} piece(s) are back to "to do". Pull to refresh Collabs and Ongoing.`);
} catch (e) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
