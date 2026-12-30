#!/bin/bash
# Called with a fixed operation by the desktop host. No model or HTTP arguments.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077
. /etc/os-release
[[ $ID == ubuntu && $(uname -m) == x86_64 && -d /run/systemd/system ]] || exit 41
cache=/mnt/d/Cache
if [[ ! -d /mnt/d || ! -w /mnt/d ]]; then cache="$HOME/.cache/dsh-noca"; fi
fetch() {
  local url=$1 file=$2 sha=$3 dest=$4
  mkdir -p "$cache"
  if [[ -f "$cache/$file" ]]; then
    cp "$cache/$file" "$dest"
    if echo "$sha  $dest" | sha256sum -c --status; then return; fi
  fi
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-time 300 "$url" -o "$dest"
  echo "$sha  $dest" | sha256sum -c --status || exit 42
  local temp
  temp=$(mktemp "$cache/dsh.XXXXXXXX")
  cp "$dest" "$temp"
  mv -fT "$temp" "$cache/$file"
}
case "$1" in
  runtime)
    [[ $EUID == 0 ]]
    tmp=$(mktemp -d)
    trap 'rm -rf -- "$tmp"' EXIT
    packages=()
    command -v docker >/dev/null && command -v dockerd >/dev/null || packages+=(docker.io)
    command -v curl >/dev/null || packages+=(curl ca-certificates)
    command -v ssh >/dev/null || packages+=(openssh-client)
    if [[ $2 == managed ]]; then
      command -v qemu-system-x86_64 >/dev/null || packages+=(qemu-system-x86)
      command -v qemu-img >/dev/null || packages+=(qemu-utils)
      command -v genisoimage >/dev/null || packages+=(genisoimage)
    fi
    if (( ${#packages[@]} )); then
      export DEBIAN_FRONTEND=noninteractive
      opts=(-o Acquire::Retries=2 -o DPkg::Lock::Timeout=120)
      if [[ -f /etc/apt/sources.list.d/ubuntu.sources ]]; then
        sed 's|http://archive.ubuntu.com|https://archive.ubuntu.com|g;s|http://security.ubuntu.com|https://security.ubuntu.com|g' /etc/apt/sources.list.d/ubuntu.sources > "$tmp/ubuntu.sources"
        opts+=(-o Dir::Etc::sourcelist="$tmp/ubuntu.sources" -o Dir::Etc::sourceparts=-)
      fi
      apt-get "${opts[@]}" update
      pool="$cache/apt-ubuntu-$VERSION_CODENAME-amd64"
      mkdir -p "$pool"
      # Only reuse matching archives whose SHA256 comes from the signed APT index.
      apt-get "${opts[@]}" --print-uris -y --no-install-recommends install "${packages[@]}" >"$tmp/list"
      while read -r uri name size hash; do
        [[ $name == *.deb && $name != */* && -f "$pool/$name" ]] || continue
        cp "$pool/$name" "$tmp/pkg.deb"
        expected=$(apt-cache "${opts[@]}" show "${name%%_*}" | awk -v n="$size" '/^Size:/{ok=($2==n)} /^SHA256:/ && ok {print $2; exit}')
        if echo "$expected  $tmp/pkg.deb" | sha256sum -c --status; then
          install -m644 "$tmp/pkg.deb" "/var/cache/apt/archives/$name"
        fi
      done <"$tmp/list"
      apt-get "${opts[@]}" -y --no-install-recommends --download-only install "${packages[@]}"
      for deb in /var/cache/apt/archives/*.deb; do
        [[ ! -f "$deb" ]] || cp --no-clobber "$deb" "$pool/"
      done
      apt-get "${opts[@]}" -y --no-install-recommends --no-download install "${packages[@]}"
    fi
    if ! command -v cosign >/dev/null; then
      fetch https://github.com/sigstore/cosign/releases/download/v3.1.7/cosign-linux-amd64 cosign-v3.1.7-linux-amd64 51c91de4d1a42872db0067b48518175e8cb08f6c1d53c21bdc8cb1c552f53afe "$tmp/cosign"
      install -m755 "$tmp/cosign" /usr/local/bin/cosign
    fi
    systemctl start docker
    ;;
  cli)
    bin="$HOME/.local/opt/noca-0.0.2"
    if command -v noca >/dev/null || [[ -x "$bin/noca" ]]; then exit 0; fi
    mkdir -p "$bin"
    tmp=$(mktemp -d "$bin/.setup.XXXXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT
    fetch https://github.com/NVIDIA/NOCA/releases/download/v0.0.2/noca_0.0.2_linux_amd64.tar.gz noca_0.0.2_linux_amd64.tar.gz 593e9d3dfa4c9d3c1f976e3b3a9a36d9a1ef6e3cfcab230bf9c1de643f5cbe1a "$tmp/archive"
    tar -xzf "$tmp/archive" -C "$tmp" noca
    chmod 700 "$tmp/noca"
    "$tmp/noca" version >/dev/null
    mv -T "$tmp/noca" "$bin/noca"
    ;;
  start)
    [[ $EUID == 0 ]]
    helper=/usr/local/sbin/dsh-noca-start
    [[ $(stat -c %u:%a "$helper") == 0:755 && ! -L $helper ]] || exit 43
    exec "$helper"
    ;;
  *) exit 44 ;;
esac
