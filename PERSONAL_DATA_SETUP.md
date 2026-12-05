# Optional personal calibration backup

1. Open the [Supabase dashboard](https://supabase.com/dashboard) and create a project on the Free plan.
2. Open **SQL Editor**, choose **New query**, paste the contents of **supabase/migrations/202612050001_personal_calibration.sql**, and run it once in that project.
3. In **Authentication → URL Configuration**, add **http://localhost:5173** to the allowed redirect URLs. Keep email sign-in enabled.
4. In the project’s **Connect** dialog, copy the project URL and publishable key. In the folder with **package.json**, create **.env.local**. Add **VITE_SUPABASE_URL=https://your-project.supabase.co** on the first line and **VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_replace_me** on the second line. Substitute your URL and publishable key.
5. Restart the local development server with **npm.cmd run dev**. Open EyeControl Settings and enable retention for future successful calibrations. Sign in by email, confirm backup consent, and click **Back up calibration history**. Older coefficient-only saves have no labelled samples to retain.
6. Use **Export personal data** for a local JSON copy. **Delete Saved Calibration** clears the browser’s calibration and retained samples. **Delete cloud backup** removes the signed-in account’s calibration and model records from Supabase. Each storage location has its own deletion control.

## Optional private training workflow

Training jobs and local model comparisons are paused during gaze regression recovery. The backup controls remain available.

1. Use a private GitHub repository containing this project at its root.
2. In GitHub **Settings → Secrets and variables → Actions**, add **SUPABASE_URL** and **SUPABASE_SERVER_KEY**. Use a server secret beginning with **sb_secret_** for the second value. Keep the server key out of browser configuration and Git commits.
3. Back up at least four successful, compatible calibrations. In Supabase **Table Editor → devices**, copy the device row’s **user_id** and **id**.
4. In GitHub **Actions → Personal model training → Run workflow**, enter those values as **user_id** and **device_id**. Inspect **training_jobs** and **personal_models** in Supabase for results. Candidate weights stay in Supabase. Live inference keeps using the local calibration.
5. After checking a manual run, you can enable the weekly schedule using repository variables **ENABLE_PERSONAL_TRAINING_SCHEDULE=true**, **TRAINING_USER_ID**, and **TRAINING_DEVICE_ID**.

[Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys) · [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security)
