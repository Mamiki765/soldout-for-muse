#!/bin/sh
# SOLD OUT for Muse — 本番VMの「いつもの更新」を1コマンドにしたもの。
#   取得 → 動かしたままビルド → 止める → DBのバックアップ → (市場の初期投入) → (キット) → 起動 → 様子見
# 要るところ (data/ の写し、docker、画像の箱) では自分で sudo を付けます。
#
# 使い方 (VM で):
#   sodeploy                 いつもの更新
#   sodeploy --kit           キットが変わる版 (tools/build-kit.sh も回す)
#   sodeploy --seed 12       市場の初期投入がある版 (seed-market 12)
#   sodeploy --kit --seed 12 両方
#   sodeploy --dry-run       やることを表示するだけ (何も変えない)
#   sodeploy --install       「sodeploy」の短い名前を ~/.bashrc に登録する (最初に1回)
#
# 認証情報が出るもの (git remote -v・env・.env など) は表示しません。
# This program is free software under the GNU GPL v2 or later. See LICENSE.
set -eu

SELF="$(readlink -f "$0")"
APP_DIR="$(cd "$(dirname "$SELF")/.." && pwd)"
cd "$APP_DIR"

KIT=0
SEED=""
DRY=0
ASSETS_ROOT="$APP_DIR/data/assets"   # 画像・キットの置き場はここ1か所 (サーバーの /data/assets。2.2.4 で統一)
BACKUP_ROOT="${BACKUP_ROOT:-$HOME/backup}"

say()  { printf '\n== %s\n' "$*"; }
warn() { printf '!! %s\n' "$*" >&2; }
die()  { warn "$*"; exit 1; }
run()  {
  printf '  $ %s\n' "$*"
  [ "$DRY" = 1 ] || "$@"
}

usage() { sed -n '2,13p' "$SELF" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --kit) KIT=1 ;;
    --seed)
      [ $# -ge 2 ] || die "--seed には時間 (例 --seed 12) を付けてください"
      SEED="$2"; shift ;;
    --seed=*) SEED="${1#--seed=}" ;;
    --dry-run|-n) DRY=1 ;;
    --install)
      LINE="alias sodeploy='sh $APP_DIR/tools/deploy.sh'"
      if grep -qs "alias sodeploy=" "$HOME/.bashrc"; then
        echo "もう登録されています (~/.bashrc の alias sodeploy)。"
      else
        printf '\n# SOLD OUT の更新 (tools/deploy.sh)\n%s\n' "$LINE" >> "$HOME/.bashrc"
        echo "~/.bashrc に登録しました: $LINE"
      fi
      echo "次からは「sodeploy」だけで更新できます。今の画面では「. ~/.bashrc」を打ってから (同じ行に続けず、次の行で) sodeploy、またはつなぎ直してください。"
      exit 0 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "知らないオプションです: $1" ;;
  esac
  shift
done
case "$SEED" in
  ''|*[!0-9]*) [ -z "$SEED" ] || die "--seed の値は数字にしてください (いま: $SEED)" ;;
esac

# docker が sudo なしで使えなければ sudo を付ける (docker グループに入っていない場合)
if docker info >/dev/null 2>&1; then DOCKER="docker"; else DOCKER="sudo docker"; fi
dc() { run $DOCKER compose "$@"; }

# 取得先にトークンが埋め込まれていたら、値は出さずに止める (公開リポジトリなのでトークンなしで取る決まり)
if git remote get-url origin 2>/dev/null | grep -q '//[^/]*@'; then
  warn "origin の URL に認証情報らしきものが入っています (値は表示しません)。取得はトークンなしで行う決まりなので止めます。"
  warn "直し方 (1回だけ): cd $APP_DIR && git remote set-url origin https://github.com/Mamiki765/soldout-for-muse.git"
  exit 1
fi

OLD_VER="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package.json | head -n 1)"

if [ "${SODEPLOY_PULLED:-0}" = 1 ]; then
  say "1/6 取得: 済み (新しい deploy.sh でやり直しています)"
  OLD_VER="${SODEPLOY_OLD_VER:-$OLD_VER}"
else
  say "1/6 取得 (git pull)"
  BEFORE="$(git hash-object tools/deploy.sh)"
  run git pull --ff-only
  # この deploy.sh 自身が更新されたら、新しいほうでやり直す
  if [ "$DRY" = 0 ] && [ "$(git hash-object tools/deploy.sh)" != "$BEFORE" ]; then
    echo "  deploy.sh が新しくなったので、新しいほうで続けます"
    set --
    [ "$KIT" = 1 ] && set -- "$@" --kit
    [ -n "$SEED" ] && set -- "$@" --seed "$SEED"
    SODEPLOY_PULLED=1 SODEPLOY_OLD_VER="$OLD_VER" exec sh "$APP_DIR/tools/deploy.sh" "$@"
  fi
fi
NEW_VER="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package.json | head -n 1)"
echo "  版: $OLD_VER → $NEW_VER"

say "2/6 動かしたままビルド"
dc build

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP="$BACKUP_ROOT/soldout-before-$NEW_VER-$STAMP"

say "3/6 止める"
dc stop

# ここから先で失敗したら、止まったままにせず知らせる
started=0
on_exit() {
  code=$?
  if [ "$started" = 0 ] && [ "$DRY" = 0 ] && [ "$code" != 0 ]; then
    warn "途中で止まりました (いまサーバーは止まっています)。"
    warn "バックアップ: $BACKUP"
    warn "原因を直して sodeploy をもう一度、急いで動かすだけなら: cd $APP_DIR && $DOCKER compose up -d"
  fi
}
trap on_exit EXIT

say "4/6 DBのバックアップ → $BACKUP"
run mkdir -p "$BACKUP"
# data/ は古い写しなどがコンテナの利用者のもので cp が Permission denied になるので、そのときは sudo で写す
if [ "$DRY" = 1 ]; then
  run cp -p data/soldout.sqlite* "$BACKUP/"
elif ! cp -p data/soldout.sqlite* "$BACKUP/" 2>/dev/null; then
  echo "  (自分の権限では写せないので sudo で写します)"
  run sudo sh -c 'cp -p data/soldout.sqlite* "$1/"' sh "$BACKUP"
  run sudo chown -R "$(id -u):$(id -g)" "$BACKUP"
fi
if [ "$DRY" = 0 ]; then
  [ -s "$BACKUP/soldout.sqlite" ] || die "バックアップに soldout.sqlite がありません"
  ls -la "$BACKUP"
fi

if [ -n "$SEED" ]; then
  say "4b 市場の初期投入 (seed-market $SEED)"
  dc run --rm soldout seed-market "$SEED"
fi

started=1   # ここまで来ればバックアップは取れている。キットで失敗しても起動はする
trap - EXIT

# 画像・キットの置き場は data/assets の1か所に統一した (2.2.4)。
# 前は /srv/bot-assets/soldout に作っていて、サーバーはそこをつないでいないので zip が 404 だった。
# 念のため、サーバーが /data/assets を別の場所につないでいたら止める (つなぎ先 Mounts だけを見る。環境変数は認証情報が入るので見ない)
assets_on_host() {
  cid="$($DOCKER compose ps -a -q soldout 2>/dev/null | head -n 1)"
  [ -n "$cid" ] || return 0
  $DOCKER inspect -f '{{range .Mounts}}{{.Destination}}|{{.Source}}{{"\n"}}{{end}}' "$cid" 2>/dev/null | awk -F'|' '$1 == "/data/assets" { print $2; exit }'
}

kit_failed=0
if [ "$KIT" = 1 ]; then
  other="$(assets_on_host || true)"
  if [ -n "$other" ] && [ "$other" != "$ASSETS_ROOT" ]; then
    warn "サーバーは /data/assets を $other につないでいます。置き場は $ASSETS_ROOT に統一したので、compose の assets のつなぎを外してから --kit で回してください (キットは作りません)"
    KIT=0
    kit_failed=1
  fi
fi

if [ "$KIT" = 1 ]; then
  say "5/6 キット (build-kit.sh → $ASSETS_ROOT)"
  [ -d "$ASSETS_ROOT" ] || run sudo mkdir -p "$ASSETS_ROOT"
  if [ -w "$ASSETS_ROOT" ] || [ "$DRY" = 1 ]; then
    run env ASSETS_ROOT="$ASSETS_ROOT" sh tools/build-kit.sh || { warn "キットの作成に失敗しました (サーバーは起動します)"; kit_failed=1; }
  else
    run sudo env ASSETS_ROOT="$ASSETS_ROOT" sh tools/build-kit.sh || { warn "キットの作成に失敗しました (サーバーは起動します)"; kit_failed=1; }
    run sudo chown -R 1000:1000 "$ASSETS_ROOT" || true
  fi
else
  say "5/6 キット: 今回はなし (--kit で回します)"
fi

say "6/6 起動"
dc up -d
if [ "$DRY" = 0 ]; then
  printf '  起動を待っています'
  ok=0; i=0
  while [ $i -lt 30 ]; do
    if curl -fsS --connect-timeout 2 --max-time 4 -o /dev/null http://127.0.0.1:8951/api/v1/help 2>/dev/null; then ok=1; break; fi
    printf '.'; sleep 2; i=$((i + 1))
  done
  echo
  $DOCKER compose ps
  if [ "$ok" = 1 ]; then
    if [ "$kit_failed" = 1 ]; then
      warn "サーバーは起動しましたが、キットの反映は未完了です。原因を直して --kit で回し直してください。バックアップ: $BACKUP"
      exit 1
    fi
    say "できました: $OLD_VER → $NEW_VER (バックアップ $BACKUP)"
  else
    warn "しばらく (最大およそ3分) 待っても応答がありません。様子: $DOCKER compose logs --tail 50"
    warn "元に戻すときは、コードと一緒にこのバックアップの DB も戻します: $BACKUP"
    exit 1
  fi
fi
