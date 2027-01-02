#!/usr/bin/perl
# 品のデータ src/data/items.json を作るツール (2.0.2 から)。
# 使い方: perl tools/dump-items.pl normal > src/data/items.json   (npm run items)
#
# 土台は tools/items-base-2.0.1.json (2.0.1 の items.json そのもの)。2.0.2 以降の変更は、
# tools/ に差分の JSON を足し、このファイルの「2.0.2 以降の差分」に読み込む処理を足す。
# 2.0.1 までの差分 (tools/fashion-v020.json 〜 tools/v200-handy.json) は土台に織り込み済みの記録で、
# 書き換えても items.json は変わらない。土台は原作の定義と記録から
# perl tools/replay-items-2.0.1.pl normal で作り直せる (test/items-base.test.ts が一致を確かめる)。
#
# --original (原作79種との比較用) は、原作の定義を読む tools/replay-items-2.0.1.pl にそのまま回す。
# This file is part of SOLD OUT for Muse (GPL v2 or later).
use strict;
use warnings;
use JSON::PP;
use FindBin;

if (grep { $_ eq '--original' } @ARGV) {
	exec($^X, "$FindBin::Bin/replay-items-2.0.1.pl", @ARGV) or die $!;
}
my $towntype = $ARGV[0] // 'normal';
die "土台 (2.0.1) は TOWN_TYPE normal だけです。ほかの型は perl tools/replay-items-2.0.1.pl $towntype --original で原作を見てください\n" if $towntype ne 'normal';

# 文字列は UTF-8 のバイト列のまま扱う (書き出しも同じバイト列になる)
open(my $fh, '<:raw', "$FindBin::Bin/items-base-2.0.1.json") or die $!;
my $data = JSON::PP->new->decode(do { local $/; <$fh> });
close $fh;
my %by_no = map { $_->{no} => $_ } @{ $data->{items} };

# ---- 2.0.2 以降の差分 ----
# 例: open で tools/v202.json を読み、$by_no{品番} の欄を書き換える・品を push する・$data->{define}{version} を上げる。
# 品番は連番 (今の最後の品番 + 1) で足す。

# 差分 JSON の形 (tools/v202.json など):
#   define    : { 欄: 値 }                       define の欄を書き換える
#   items     : { 品番: { 欄: 値 } }              品の欄を書き換える。値が null なら欄を消す
#   recipes   : [ { item: 品番, name: 使い方の名前, get: { 品番: { 欄: 値 } }, use: { 品番: { 欄: 値 } } } ]
#               作り方・行き先の成果 (get) と材料 (use) の行を、品番で選んで書き換える (行は足さない。値が null の行は消す)
#   add_items : [ 品 ]                            品を足す。品番は連番 (今の最後の品番 + 1)
#   add_uses  : { 品番: [ 使い方 ] }              本・道具の uses の後ろに使い方を足す。no は連番
#   add_events: [ イベント ]                       イベントを足す。code は今あるものと重ねない (2.3.0)
#   set_events: { イベントの code: { 欄: 値 } }      今あるイベントの欄 (endmsg など) を書き換える (2.31.0)
#   add_event_params: { イベントの code: [ {item_no, key, op, value} ] }  今あるイベントの対象に品を足す (2.29.0)。
#               品を足すときは、似た品が入っているイベント (ブーム・特需・不足など) にも足すか決める (test/v2290-event-items.test.ts)
#   set_uses  : { 品番: { 使い方番号: { 欄: 値 } } }  今ある使い方の欄 (name・info・okmsg など) を書き換える (2.13.0、カタログの名前の変更)
sub apply_diff {
	my ($file) = @_;
	open(my $vf, '<:raw', "$FindBin::Bin/$file") or die "$file: $!";
	my $v = JSON::PP->new->decode(do { local $/; <$vf> });
	close $vf;
	$data->{define}{$_} = $v->{define}{$_} for keys %{ $v->{define} // {} };
	for my $no (keys %{ $v->{items} // {} }) {
		my $it = $by_no{$no} or die "$file: 品番 $no がありません";
		my $set = $v->{items}{$no};
		for my $k (keys %$set) {
			if (defined $set->{$k}) { $it->{$k} = $set->{$k} } else { delete $it->{$k} }
		}
	}
	for my $r (@{ $v->{recipes} // [] }) {
		my $it = $by_no{ $r->{item} } or die "$file: 品番 $r->{item} がありません";
		my @u = grep { ($_->{name} // '') eq $r->{name} } @{ $it->{uses} // [] };
		die "$file: $r->{item} に「$r->{name}」がちょうど1つではありません" unless @u == 1;
		for my $side ('get', 'use') {
			for my $no (keys %{ $r->{$side} // {} }) {
				my @l = grep { $_->{item_no} == $no } @{ $u[0]{$side} };
				die "$file: 「$r->{name}」の $side に品番 $no がちょうど1行ではありません" unless @l == 1;
				# 値が null ならその行を消す (2.11.0: 山の地図の干し草の副産物)
				if (!defined $r->{$side}{$no}) {
					$u[0]{$side} = [ grep { $_->{item_no} != $no } @{ $u[0]{$side} } ];
					next;
				}
				$l[0]{$_} = $r->{$side}{$no}{$_} for keys %{ $r->{$side}{$no} };
			}
		}
	}
	for my $it (@{ $v->{add_items} // [] }) {
		my $last = $data->{items}[-1]{no};
		die "$file: 品番は連番で足す ($last の次に $it->{no})" if $it->{no} != $last + 1;
		push @{ $data->{items} }, $it;
		$by_no{ $it->{no} } = $it;
	}
	for my $no (sort { $a <=> $b } keys %{ $v->{add_uses} // {} }) {
		my $it = $by_no{$no} or die "$file: 品番 $no がありません";
		for my $u (@{ $v->{add_uses}{$no} }) {
			die "$file: 品番 $no のレシピ番号は連番で足す" if $u->{no} != scalar @{ $it->{uses} };
			push @{ $it->{uses} }, $u;
		}
	}
	for my $no (keys %{ $v->{set_uses} // {} }) {
		my $it = $by_no{$no} or die "$file: 品番 $no がありません";
		for my $un (keys %{ $v->{set_uses}{$no} }) {
			my $u = $it->{uses}[$un] or die "$file: 品番 $no に使い方 $un がありません";
			$u->{$_} = $v->{set_uses}{$no}{$un}{$_} for keys %{ $v->{set_uses}{$no}{$un} };
		}
	}
	for my $e (@{ $v->{add_events} // [] }) {
		die "$file: イベント $e->{code} はもうあります" if grep { $_->{code} eq $e->{code} } @{ $data->{events} };
		push @{ $data->{events} }, $e;
	}
	for my $code (keys %{ $v->{set_events} // {} }) {
		my ($e) = grep { $_->{code} eq $code } @{ $data->{events} };
		die "$file: イベント $code がありません" if !$e;
		$e->{$_} = $v->{set_events}{$code}{$_} for keys %{ $v->{set_events}{$code} };
	}
	for my $code (keys %{ $v->{add_event_params} // {} }) {
		my ($e) = grep { $_->{code} eq $code } @{ $data->{events} };
		die "$file: イベント $code がありません" if !$e;
		for my $p (@{ $v->{add_event_params}{$code} }) {
			die "$file: 品番 $p->{item_no} がありません" if !$by_no{ $p->{item_no} };
			die "$file: $code の品番 $p->{item_no} の $p->{key} はもうあります" if grep { $_->{item_no} == $p->{item_no} && $_->{key} eq $p->{key} } @{ $e->{params} };
			push @{ $e->{params} }, $p;
		}
	}
}

# 2.0.2: 掘り出し物の還流率 50%、銘木・舶来の織物の売れにくさ
apply_diff('v202.json');
# 2.1.0: 3次以上の完成品の値上げ
apply_diff('v203-finished.json');
# 2.1.0: 装飾細工の上位レシピと『装飾細工の図案集』、ミノバター
apply_diff('v203-deco.json');
apply_diff('v203-butter.json');
# 2.1.0: 鉱石の行き先 (砂鉄の河床・青晶洞・深層の鉱脈) の出る量、樹脂板の材料と出来高
apply_diff('v203-ore.json');
# 2.2.0: ミュートハンマー (ミューズの樹と同じ版)
apply_diff('v220-tree.json');
# 2.3.0: アンケートの飾り家具16点と家具カタログ4「縁側」 (名前は仮)
apply_diff('v230-furniture.json');
# 2.3.0: 聖夜の市 (毎年12/10〜12/31 の季節行事。季節の品160〜168、季節の行き先・作り方、イベント xmas)
apply_diff('v230-xmas.json');
# 2.4.0: 一覧の並び順 (sort)。店そのものに使う品を 10001〜 に
apply_diff('v240-sort.json');
# 2.5.0: 研磨宝石・精鋼板の出来高・所持上限を倍、維持費を半分、作れる職の中で使う数を倍
apply_diff('v250-materials.json');
# 2.6.0: アンケートの飾り家具・第2弾24点 (カタログ1〜4の説明の家具の数)
apply_diff('v260-furniture.json');
# 2.7.0: 装飾細工入門でもミスリル線を作れる (材料・時間は剣の鍛え方と同じ、出来高は剣より少ない20本)
apply_diff('v270-mithril-wire.json');
# 2.8.2: 転職のススメ（無料版）。職のない店への配布と、新しい店に1つ (一覧には出さない)
apply_diff('v282-free-job.json');
# 2.9.0: アンケートの飾り家具・第3弾17点と家具カタログ5「仕事場」
apply_diff('v290-furniture.json');
# 2.9.0: 仕事の道具 (技の本・地図・ツルハシ・オノ) の所持上限を倍に
apply_diff('v290-work-tools.json');
# 2.10.0: 1個売れたときの人気の上がり方に値段の補正 (√)。高い品を少し売る店が上がりにくかったのを均す
apply_diff('v2100-pop-price.json');
# 2.11.0: 聖夜の市のオーバーラン「聖夜の輝き」のイベント
apply_diff('v2110-xmas-glow.json');
# 2.11.0: 木こりの売上の底上げ。山の地図の干し草の副産物をやめ、同じ標準価格ぶんをその行き先の品に回す。木こりの上の品の客を増やす
apply_diff('v2110-wood.json');
# 2.12.0: 固定家具の大理石・黒玉。要る数は変えず、石切り場の大理石・炭鉱の黒玉の取れ高を上げ、おまけの切り石・石炭を減らす (1時間の稼ぎは今と同じくらい)
apply_diff('v2120-stone-jet.json');
# 2.12.2: 本の説明に傷み方を書く。作業に使う本は何セットでも1回分、材料欄の道具の本はセット数に応じて (数字は変えない)
apply_diff('v2122-book-wear.json');
# 2.13.0: 家具カタログの中身の並べ替え (冊の名前・説明・執筆の名前) と、置き換え用の家具カタログ引換券 (171)
apply_diff('v2130-catalog-reorg.json');
# 2.14.0: おしごと福袋 (納品いいね2位・3位の賞品の当たり枠)。開けたときの職で中身が変わる
apply_diff('v2140-job-bag.json');
# 2.16.0: 人口の自然減を peopledownshops 店ぶんで止める (店が増えるだけで人口が下がらないように)
apply_diff('v2160-people-down.json');
# 2.16.1: 住民 (お客) が買わない品の説明に、店どうしの取引で動く品だと書く (目安箱#54)
apply_diff('v2161-residents.json');
# 2.17.0: 装飾細工の図案集の値段を、材料より高く・ほかの2冊目の本と本屋の利益がそろうように (目安箱#70)
apply_diff('v2164-pattern-book.json');
# 2.17.0: 切り石・大理石・硝子板を住民 (お客) も買う品に。売れ方は標準価格のわりに控えめ (目安箱#71)
apply_diff('v2164-stone-residents.json');
# 2.17.0: 宝くじの当たりを資金へ (税なし) と、いいねショップの宝くじ（いいね）(173)
apply_diff('v2170-like-lottery.json');
# 2.17.1: 通常くじ・いいねくじの所持枠と、配当・確率・円基準の還元率の案内
apply_diff('v2171-lottery.json');
# 2.18.0: おしごと福袋の職なし・なんでも屋の中身を、ほかの職より少し得なくらいに (ハッカ味16本→8本)
apply_diff('v2180-job-bag-mint.json');
# 2.23.0: 行商人の道具 (行商の背負い鞄 174) と、革細工入門の作り方。効き目は src/engine/gather-tools.ts
apply_diff('v2230-peddle-pack.json');
# 行商人の持ち味 (仕入れの取引時間・売上税) を、剣市への地図と転職のススメの説明に書く (文だけ)
apply_diff('peddle-info.json');
# 2.24.0: 飾り家具第5弾20点を足した家具カタログ1〜5の説明 (各26種)
apply_diff('v2240-furniture.json');
# 2.24.1: 陳列棚増築取壊キットの説明に、1回目は見込みだけが返ることを書く (文だけ、第3回アンケート)
apply_diff('v2241-shelf-kit-info.json');
# 2.25.0: 石切り場の切り石を増やし、大理石を少し減らす (目安箱#87)
apply_diff('v2250-cut-stone.json');
# 2.25.0: ツルハシ・オノ・行商の背負い鞄の説明に、まとめても1往復ごとに傷むと書く (文だけ、目安箱#88)
apply_diff('v2250-tool-wear-info.json');
# 2.26.0: 陳列棚増築取壊キットの説明に、費用と時間は変えたあとの棚の数で決まり、減らすときも掛かると書く (文だけ、目安箱#90)
apply_diff('v2252-shelf-kit-info.json');
# 2.28.0: お正月の納品「新春大商い祭　〜もちもち福袋大作戦〜」とお年玉減税のイベント
apply_diff('v2280-newyear.json');
# 2.29.0: 後から足した品を、似た品の入っているイベントに入れる (ミノバター・装飾の3品・図案集・家具カタログ・漆・銘木・織物・香木・チョーカー・鎧下)
apply_diff('v2290-event-items.json');
# 2.29.0: 本執筆キット・修行キットの維持費を標準価格の1割に
apply_diff('v2290-kit-upkeep.json');
# 2.29.0: お年玉ポチ袋(2027) (175)。開けるとお金 (非課税) とココア味が出る。元日0時にサーバーが配る
apply_diff('v2290-otoshidama.json');
# 2.30.0: 近くの鉱山への地図で研磨宝石を磨ける。本職より出来高の少ない作り方の名前に（簡易）
apply_diff('v2300-simple-recipes.json');
# 2.31.0: お年玉減税の終わりの知らせに、そのあとは部屋の割引だと書く (文だけ)
apply_diff('v2310-room-tax.json');

binmode STDOUT, ':raw';
print JSON::PP->new->canonical->pretty->encode($data);
