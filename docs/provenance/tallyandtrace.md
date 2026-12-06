# Tally & Trace case study screens: provenance

The four screens on the Tally & Trace case study come from the made-up `household` demo data of the Tally & Trace
frontend (mockApi), captured by its ui-verify suite: the lead, Accounts and Transactions in the dark theme, and the last one in the light theme. This file records how each published WebP was made. It
holds hashes and identifiers only, no filesystem paths.

Each WebP is the top-left crop of its source PNG, 1440 px wide, cut to the frame's ratio (16 to 9 for the lead, 16 to
10 for the other three), then resized to the width in its file name and encoded by PRV-8's photo script
(`writeVariants`, WebP quality 80, all metadata stripped). The crop heights are 810 px (lead) and 900 px (the rest).
Rerunning that script on the source PNG with these settings reproduces the WebP byte for byte.

| file                  | webp sha256                                                      | source png sha256                                                | tally and trace commit                   | run nonce |
| --------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------- | --------- |
| lead-1440.webp        | 3cc93a2aef7a5ab39e0dfb8ff12c1b632b5e379c6455e00f7309bbca7909e073 | e57867f210d335c045587b5d367edf8a9e917fb59c1c58f90f774f1431b18c95 | 7c70e81f997d096adb03460c1edd342149ddba9e | ab1f4573  |
| accounts-960.webp     | 65424409038af1b4ca80435f4f4560ee62177a56f9b9b1510f56b7e7100ce637 | 2e6c123ff8f23b32a9afd13be9ef94b430376367d728e6ec8b008ddc2f9c0f19 | 7c70e81f997d096adb03460c1edd342149ddba9e | ab1f4573  |
| transactions-960.webp | 6a86829436b60958bd95aadb9485d63d68c88f31c4516f15540a7b8241b24391 | 45d6e2f8142398898676b542d1bcfd4b0150bb5e1d0ec4973ae2f4fc950cd45f | 7c70e81f997d096adb03460c1edd342149ddba9e | ab1f4573  |
| light-960.webp        | 473985bad025c207ba0e047fc2456f2c25632b125066cb5eca241e44d1f7c748 | 6577fafeb9d04d61cdfa4d45e1cbd3bd2010e1f4540846e6e2ae326a017dced4 | 7c70e81f997d096adb03460c1edd342149ddba9e | ab1f4573  |
