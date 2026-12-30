#!/bin/bash
# draw-all.sh OUT [ids file]: times drawing of every preset in software (lavapipe), a batch of 60 at a time; run again to go on
OUT=$1; IDS=${2:-/root/order.txt}; touch $OUT; export VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.json
for n in $(seq 200); do
  awk 'NR==FNR{d[$2]=1;next}!($1 in d)' $OUT $IDS > /tmp/left.txt; [ -s /tmp/left.txt ] || break
  timeout 400 node /mnt/project-files/stims/frame-cost/src/try-draw.mjs 5440 cpu '{"chunk":2,"chunks":8,"bursts":4,"settle":200,"pre":4}' $(head -60 /tmp/left.txt) 2>/dev/null | grep -E '^([0-9]+x[0-9]+|undefined) ' > /tmp/batch.txt
  [ -s /tmp/batch.txt ] || echo "undefined $(head -1 /tmp/left.txt) E stuck" > /tmp/batch.txt
  cat /tmp/batch.txt >> $OUT
done; echo ALLDONE >> $OUT.log
