#!/bin/zsh
# Runs a script with Node 22 or newer. Apps started from Finder don't get the shell's PATH, so look for it.
for n in ${CHROMEBRIDGE_NODE:-} ${(f)"$(whence -p node)"} ~/.nvm/versions/node/v<22->.*/bin/node(NnOn) /opt/homebrew/bin/node(N) /usr/local/bin/node(N); do
  [[ -x $n ]] && v=$($n -p 'process.versions.node.split(".")[0]' 2>/dev/null) && (( v >= 22 )) && exec $n "$@"
done
echo "Chrome Bridge needs Node 22 or newer" >&2; exit 97
