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

# 2.0.2: 掘り出し物の還流率 50%、銘木・舶来の織物の売れにくさ (tools/v202.json)。欄の値が null なら欄を消す
{
	open(my $vf, '<:raw', "$FindBin::Bin/v202.json") or die $!;
	my $v = JSON::PP->new->decode(do { local $/; <$vf> });
	close $vf;
	$data->{define}{$_} = $v->{define}{$_} for keys %{ $v->{define} };
	for my $no (keys %{ $v->{items} }) {
		my $it = $by_no{$no} or die "品番 $no がありません";
		my $set = $v->{items}{$no};
		for my $k (keys %$set) {
			if (defined $set->{$k}) { $it->{$k} = $set->{$k} } else { delete $it->{$k} }
		}
	}
}

# 2.0.3: 3次以上の完成品の値上げ (tools/v203-finished.json)。欄の値が null なら欄を消す
{
	open(my $vf, '<:raw', "$FindBin::Bin/v203-finished.json") or die $!;
	my $v = JSON::PP->new->decode(do { local $/; <$vf> });
	close $vf;
	for my $no (keys %{ $v->{items} }) {
		my $it = $by_no{$no} or die "品番 $no がありません";
		my $set = $v->{items}{$no};
		for my $k (keys %$set) {
			if (defined $set->{$k}) { $it->{$k} = $set->{$k} } else { delete $it->{$k} }
		}
	}
}

# 2.0.3: 装飾細工の上位レシピと『装飾細工の図案集』 (tools/v203-deco.json)、ミノバター (tools/v203-butter.json)。
# 品は品番の順に足し、レシピは本・道具の uses の後ろに足す
for my $file ('v203-deco.json', 'v203-butter.json') {
	open(my $vf, '<:raw', "$FindBin::Bin/$file") or die $!;
	my $v = JSON::PP->new->decode(do { local $/; <$vf> });
	close $vf;
	for my $it (@{ $v->{add_items} }) {
		my $last = $data->{items}[-1]{no};
		die "品番は連番で足す ($last の次に $it->{no})" if $it->{no} != $last + 1;
		push @{ $data->{items} }, $it;
		$by_no{ $it->{no} } = $it;
	}
	for my $no (sort { $a <=> $b } keys %{ $v->{add_uses} }) {
		my $it = $by_no{$no} or die "品番 $no がありません";
		for my $u (@{ $v->{add_uses}{$no} }) {
			die "品番 $no のレシピ番号は連番で足す" if $u->{no} != scalar @{ $it->{uses} };
			push @{ $it->{uses} }, $u;
		}
	}
}

binmode STDOUT, ':raw';
print JSON::PP->new->canonical->pretty->encode($data);
