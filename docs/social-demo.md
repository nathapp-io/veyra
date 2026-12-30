# Social Studio Demo Mode

Open [Demo Mode on the local stage](http://127.0.0.1:51847/social/demo) or choose **Try Demo Mode** on the Social Studio sign-in screen. You can start without a provider account, owner key or model subscription. If the local server is stopped, use the [staging guide](social-stage.md).

## First walkthrough

1. Under **Publish**, click **Use a sample post** beside New post. Instagram · Terrace is selected by default. Check **Post preview** as you type. Use **Optimize with local AI** with one selected destination to inspect the suggested opening and MYT time. **Undo AI changes** restores the previous draft and timing.
2. Select a second account or use **Select all**. Switch the destination in Post preview to check each account. Choose **Later** to set a time, then **Rate limited** and **Schedule simulation**. Advance the demo clock one day. A rate-limited delivery retries once after one simulated hour. Use **Fail once** on another post to try manual retry. Cancel pending posts from Delivery activity.
3. Advance another day to see engagement. Open **Comments** to reply to one of the latest 24 sample threads. Simulated replies stay within the demo and do not inflate measured engagement.
4. Filter **Delivery activity** by Pending, Published or Failed. Its **View analytics** shortcut shows only your simulated posts. Opening the main **Analytics** tab includes sample history by default. Compare platforms or select one account. Switch between the first 24 hours and first seven days. Only complete windows contribute. Engagement is total likes and comments divided by total views. Follow counts are simulated gains. **Accounts** shows the starting balance plus gains over all simulated history.
5. Under **Accounts**, add another account or pause one. Missed slots on a paused account require manual retry after resuming. A retry blocked by another delivery needs a different clock time.
6. **Reset demo** restores the original eight accounts and 96 sample posts. No real account data is read, changed or transferred.

The clock starts on 4 January 2027 at 09:00 MYT. Only the advance buttons move time. Submitted actions are saved in local storage for this browser profile and site. They survive normal restarts. Anyone using that profile can see them. Reset demo clears the saved activity. Reload other open tabs before continuing. If storage is blocked or full, changes may last only until reload. Unsubmitted drafts and selections do not. Use synthetic text only. The demo caps a session at 40 accounts, 1,000 total posts and 500 actions. Reset to begin again.

## How the recommendations work

A local three-nearest-neighbor regression model estimates first-day engagement from opening punctuation and time of day. A question mark in the first sentence marks a question. Posts at or after 15:00 MYT enter the later group. The optimizer chooses between representative times of 09:00 and 19:00. It uses only completed posts from the selected account. It needs three observations for each of four combinations.

The optimizer compares average absolute error against a simple account mean while leaving out each observation in turn. It skips suggestions when it fails to beat the mean or the top two predictions differ by less than 0.1 percentage point. The copy preview uses a template if the opening style needs to change. No external generative model runs. The simulator deliberately gives accounts different preferences. Results exercise the workflow and cannot predict actual reach or returns.

## Preparing a real account later

The **Go live checklist** (labeled **Setup** on phones) links to **Accounts → Guided setup** in the ordinary studio. That wizard selects a saved destination, reviews network requirements and offers connection options where available. Creating a manual destination does not connect an account. On the synthetic stage provider controls are disabled. TikTok remains manual.

Use a separate owner-protected installation for [provider setup](social-grants.md). Verify permissions, identity, callback handling, billing controls and backup recovery before live use. Each external action needs its own approval. See the [readiness review](social-readiness.md).
