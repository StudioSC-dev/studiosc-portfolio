# Tally & Trace case study screens: provenance

The four screens on the Tally & Trace case study come from the made-up `household` demo data of the Tally & Trace
frontend (mockApi), captured by its ui-verify suite. This file records how each published WebP was made. It
holds hashes and identifiers only, no filesystem paths.

Each WebP is the top-left crop of its source PNG, 1440 px wide, cut to the frame's ratio (16 to 9 for the lead, 16 to
10 for the other three), then resized to the width in its file name and encoded by PRV-8's photo script
(`writeVariants`, WebP quality 80, all metadata stripped). The crop heights are 810 px (lead) and 900 px (the rest).
Rerunning that script on the source PNG with these settings reproduces the WebP byte for byte.

| file                  | webp sha256                                                      | source png sha256                                                | tally and trace commit                   | run nonce |
| --------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------- | --------- |
| lead-1440.webp        | cad542b7ac593b3a33d3355461d5595de49d265c0b4ed98f04360f8bee9a36b7 | 096f0084362ca81dc7e2eb88924a291d6c8b2a4190e28559c799ec64168cc3d9 | 7c70e81f997d096adb03460c1edd342149ddba9e | ab1f4573  |
| accounts-960.webp     | 73c615712506e8e724725170f52230243ffd30993036818777d138cc8ec863d6 | 4c5c24b289907471144728fdf4f5b370862ba2ae5775ff22b7dbc046a20dd462 | 7c70e81f997d096adb03460c1edd342149ddba9e | ab1f4573  |
| transactions-960.webp | ef41758e5105e284f89619bab1e260b3a7f8eba3f18246ba9cdb950131f0c6c9 | 2f4bdb06688f359d76bbaf364c4540593ffa920822b232c390889095e0a69986 | 7c70e81f997d096adb03460c1edd342149ddba9e | ab1f4573  |
| light-960.webp        | 473985bad025c207ba0e047fc2456f2c25632b125066cb5eca241e44d1f7c748 | 6577fafeb9d04d61cdfa4d45e1cbd3bd2010e1f4540846e6e2ae326a017dced4 | 7c70e81f997d096adb03460c1edd342149ddba9e | ab1f4573  |
