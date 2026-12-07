# -*- coding: utf-8 -*-
"""assign_images（商品↔画像の対応付け）の確認。python3 tools/examuse/test_assign_images.py で実行（Mac 以外でも動く）。
2026-12-07 依頼㉕：PalVerse 19 商品のメール（ID 90963）で画像が 1 つずつずれていた件の再現と、直った確認。"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import examuse_common as C

def run(names, files):
    prods = [{"name": n} for n in names]
    C.assign_images(prods, ["/img/90963/" + f for f in files])
    return [os.path.basename(p["image"]) if p["image"] else "" for p in prods]

# 1) 実データ：メール 90963（商品も添付も本文の順）
names = ["PalVerse BanG Dream! It's MyGO!!!!!", "PalVerse ジョジョの奇妙な冒険 ファントムブラッド戦闘潮流", "PalVerse おジャ魔女どれみ ドッカ~ン!",
         "PalVerse BanG Dream! Poppin'Party", "PalVerse BanG Dream! Roselia", "PalVerse 黒子のバスケ vol.1", "PalVerse アオのハコ",
         "PalVerse BanG Dream! Pastel*Palettes", "PalVerse BanG Dream! Afterglow", "PalVerse BanG Dream! Ave Mujica", "PalVerse ハイキュー!!",
         "PalVerse ハイキュー!!vol.2", "PalVerse 名探偵コナンvol.3", "PalVerse『進撃の巨人』The Final Season", "PalVerse 学園アイドルマスター vol.2",
         "PalVerse BanG Dream! ハロー、ハッピーワールド!", "PalVerse BanG Dream! Morfonica", "PalVerse NEEDY GIRL OVERDOSE", "PalVerse 葬送のフリーレン"]
files = ["PバンMY.jpg", "PalVerseジョジョの奇妙な冒険ファントムブラッド戦闘潮流.jpg", "PalVerseおジャ魔女どれみ ドッカ～ン！.jpg",
         "PalVerse　BanG Dream! Poppin'Party.jpg", "PalVerse　BanG Dream! Roselia.jpg", "PalVerse黒子のバスケ vol.1.jpg", "PalVerseアオのハコ.jpg",
         "PalVerseBanG Dream! Pastel＊Palettes.jpg", "PalVerse　BanG Dream! Afterglow.jpg", "PalVerseBanG Dream! Ave Mujica.jpg", "Pハイキュー.jpg",
         "Pハイキュー2.jpg", "Pコナン3.jpg", "P進撃.jpg", "P学園2.jpg", "PBANGハロー.jpg", "PBANGmorfo.jpg", "PNEEDY.jpg", "P葬送.jpg"]
got = run(names, files)
assert got == files, "\n".join("%s <- %s (期待 %s)" % (n[:30], g, f) for n, g, f in zip(names, got, files) if g != f)
# 添付の順がバラバラでも同じ（ファイル名で当てる）
import random; rnd = random.Random(1); shuf = files[:]; rnd.shuffle(shuf)
assert run(names, shuf) == files

# 2) BE@RBRICK：スパイダーマンだけファイル名が片仮名 → 名前で当たらない 1 つは残り同士（同数）で順番に
names2 = ["BE@RBRICK CHACE TOY STORY", "BE@RBRICK CHASE MICKEY MOUSE & FRIENDS", "BE@RBRICK CHASE Spider-Man: No Way Home", "BE@RBRICK CHASE GREMLINS"]
files2 = ["B@ CHACE TOY STORY.jpg", "B＠_CHASE_MICKEY_MOUSE_&_FRIENDS.jpg", "BE@RBRICKスパイダーマンNEW.jpg", "B@ CHASE GREMLINS.jpg"]
assert run(names2, files2) == files2
assert run(names2, files2[::-1]) == files2   # 添付が逆順でも名前で当たる 3 つは正しく、残り 1 つは残りの 1 枚

# 3) ファイル名が image001.png… で数が合わない（8 商品 9 枚）→ どれも決められないので空（旧版は全部 1 枚目を付けていた）
names3 = ["ポケモン%d" % i for i in range(8)]; files3 = ["image%03d.png" % i for i in range(9)]
assert run(names3, files3) == [""] * 8
# 数が合えば順番どおり
assert run(names3[:9] + ["ポケモン8"], files3) == files3
# 4) 商品 1 つ・画像 3 枚 → 先頭
assert run(["ちいかわフィギュアKH2"], ["参考画像.jpg", "chiikawa.jpg", "x.jpg"]) == ["参考画像.jpg"]
# 5) かな・カナ・長音のゆれ
assert run(["サンリオ…【きらきら】", "サンリオ…【ギャル3】"], ["…キラキラ 72個.jpg", "…-ギャル３.jpg"]) == ["…キラキラ 72個.jpg", "…-ギャル３.jpg"]
print("OK: assign_images %d 件すべて期待どおり" % 5)
