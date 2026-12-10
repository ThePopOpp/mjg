-- 6-Week Challenge: new Week 1 "Wake Up" video (re-cut uploaded to Vimeo 2026-12-09).
update public.challenge_videos
   set video_url = 'https://vimeo.com/1253320297', drive_id = null, youtube_id = null, updated_at = now()
 where slug = 'week-1';
