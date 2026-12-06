# Chiso domain website UI

Final built website after canonical-link changes, observed in a real Chromium browser at desktop and phone sizes.
The static Pages artifact was served locally on port8355; no application server or production port was used.
Real browser clicks verified home → guide → installation and phone Setup navigation.
The generated canonical/OG metadata uses https://chiso.ai and guide canonical links use their exact published paths.
The Storybook attachment preview loaded /storybook/icons/icon.svg with naturalWidth512 and no failed requests.
Public HTTP chiso.ai navigation separately returned200 for all13 guides, Storybook and its preview icon; HTTPS provisioning was still pending when these captures were made.
Logs and DNS snapshots remain outside git. Credentials were not included in browser output or artifacts.
