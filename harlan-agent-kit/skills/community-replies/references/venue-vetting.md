# Venue vetting

Vet each sub before drafting for it. Written rules and real enforcement often differ.
Run one subagent per batch of subs when there are more than three.

## Written rules

Read the rules page, the sidebar, the submit text, and pinned posts. Record:

- Self-promotion rule, quoted or paraphrased, with its link.
- Self-promotion ratio, for example "under 10% of your activity".
- Weekly promotion or showcase threads, and whether links are allowed there.
- Required flairs, and which flair fits.
- Karma and account age gates. Check Harlan's karma and account age when a gate exists.
- "No AI slop" or "no AI text" rules.
- Referral link bans. A mod can read a `?ref=` parameter as a referral link.
- Title formats the sidebar asks for.

An empty rules list does not prove AutoModerator has no filters. Say so.

## Real enforcement

Read the top posts of the past month, then the past month before that when available.

- Count maker and tool posts that survived. Record their score, comment count, flair, and framing.
- Look for removal signs: `[removed]`, `[deleted]` with a mod reply, a stickied mod comment, or a locked thread.
- Note which framing survived: "I built", a disclosure first line, numbers first, a demo video.

Give each self-promotion rule one verdict:

| Verdict | Evidence |
| --- | --- |
| Unknown | No clear violations, or the evidence does not explain the moderator action |
| Enforced | Moderators acted on every observed violation of this rule |
| Loosely enforced | Moderators acted on some observed violations of this rule and left others alone |
| No enforcement observed | Clear violations of this rule remain visible with no observed moderator action |

Count a lock as enforcement only when a moderator links it to that rule. Record the action even when uncertain.
State the sample size behind each verdict. Always follow the written rule.

## Posting windows

- Convert each top post's `created_utc` to ET and to Harlan's timezone.
- Group by weekday and by 3-hour block. Report the median score and the count per block.
- Account for daylight saving on the target date.
- Label every window "correlation only". A good hour in top posts does not prove the hour causes the score.
- Say when the sample is small, under about 10 posts in a block.

## Output per sub

- Size, if shown.
- Self-promotion rule and verdict.
- Gates and flair.
- Link allowed: yes, only in a weekly thread, or no. Ref parameter allowed: yes or no.
- Best window, with sample size.
- Fit: why Harlan's audience reads it, in one line.
