#!/bin/bash
set -eu
playwright-cli open "$VIEW_URL"
playwright-cli run-code 'async page => {
  await page.getByRole("button",{name:"Open utility pane",exact:true}).click();
  await page.getByRole("button",{name:"Browser",exact:true}).click();
  const bar=page.locator("chiso-browser-view header");
  await bar.getByText("No controller",{exact:true}).waitFor();
  const canvas=page.locator("chiso-browser-view canvas");
  await canvas.waitFor({state:"visible"});
  await page.waitForFunction(c=>Math.abs(c.getContext("2d").getImageData(c.width>>1,c.height>>1,1,1).data[2]-188)<8,await canvas.elementHandle());
  return ["Retained blue frame",await bar.getByRole("combobox").inputValue()];
}' | tee "$REPLAY_OUTPUT/reattached.txt"
grep -F "$VIEW_TARGET" "$REPLAY_OUTPUT/reattached.txt"
playwright-cli close
