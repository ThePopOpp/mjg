-- 6-Week Challenge video library, 2026-12-09:
--  * Week 2 "See the Blueprint" -> new cut ("week 2 bedrock v1", Vimeo 1253322223).
--  * Three short Week 1 clips (unlisted Vimeo; the hash after the id is required to embed),
--    placed right after Week 1. Thumbnails are Vimeo's own frames.
update public.challenge_videos
   set video_url = 'https://vimeo.com/1253322223', drive_id = null, youtube_id = null, updated_at = now()
 where slug = 'week-2';

insert into public.challenge_videos
  (slug, sort_order, badge, title, subtitle, description, embed_direct, video_url, thumbnail_url, thumbnail_dark, duration_label, status, availability)
values
  ('week-1-keeping-score', 1.1, 'Week 1 · Short', 'What Are You Keeping Score On?',
   'A short reflection on the scoreboard you''re actually playing on.',
   'A quick Week 1 reflection. Most men are keeping score on something. Name what yours is, and whether it is the scoreboard you want your life measured by.',
   false, 'https://vimeo.com/1253323353/b5f1fdfbfd',
   'https://i.vimeocdn.com/video/2234716105-e0c19692b45d09abd6fdaccbfd89ad48cdd7fc4eb07cc85ded616a720d9eabc1-d_1280x720',
   'https://i.vimeocdn.com/video/2234716105-e0c19692b45d09abd6fdaccbfd89ad48cdd7fc4eb07cc85ded616a720d9eabc1-d_1280x720',
   '0:24', 'published', 'available'),
  ('week-1-drifting', 1.2, 'Week 1 · Short', 'Where Am I Drifting?',
   'A short reflection on noticing quiet drift.',
   'A quick Week 1 reflection. Drift rarely announces itself. Take a moment to name one place in your life where you may be drifting.',
   false, 'https://vimeo.com/1253323380/1d58b76a85',
   'https://i.vimeocdn.com/video/2234716106-48ce3b916693eaa9fb41350cabb0eca69d1ce5cbefff91fdc06e62f522f99965-d_1280x720',
   'https://i.vimeocdn.com/video/2234716106-48ce3b916693eaa9fb41350cabb0eca69d1ce5cbefff91fdc06e62f522f99965-d_1280x720',
   '0:27', 'published', 'available'),
  ('week-1-prayer', 1.3, 'Week 1 · Short', 'A Prayer for One Faithful Step',
   'A short prayer to close the week.',
   'A short Week 1 prayer for the one faithful step you will take this week.',
   false, 'https://vimeo.com/1253323404/b4e12197d6',
   'https://i.vimeocdn.com/video/2234716128-1b6658d992086dffaa15da6a853548b89e0d932cea40ed9d20d988f5e22cd711-d_1280x720',
   'https://i.vimeocdn.com/video/2234716128-1b6658d992086dffaa15da6a853548b89e0d932cea40ed9d20d988f5e22cd711-d_1280x720',
   '0:23', 'published', 'available')
on conflict (slug) do update set
  video_url = excluded.video_url, thumbnail_url = excluded.thumbnail_url, thumbnail_dark = excluded.thumbnail_dark,
  duration_label = excluded.duration_label, updated_at = now();
