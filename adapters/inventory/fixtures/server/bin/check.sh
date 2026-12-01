#!/bin/sh
# alert the ops chat when the site is down
curl -fsS https://example.test/health || curl -s "https://api.telegram.org/bot$TG_TOKEN/sendMessage" -d chat_id="$TG_CHAT" -d text="site down"
