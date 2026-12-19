// Match the named branch, so deeper continuations inherit the same strategic context.
const notes: Record<string, Record<string, string>> = {
  "Italian Game": {
    "Giuoco Piano": "双方的象都瞄准对方的 f 兵。白方可用 c3 准备 d4，黑方则常用 Nf6 攻击 e4 来争取时间。",
    "Giuoco Pianissimo": "白方用 d3 稳住 e4，不急于打开中心。可以先易位，再把后翼马经 d2 和 f1 调往王翼。",
    "Two Knights Defense": "黑方先用 Nf6 攻击 e4。白马若跳到 g5 威胁 f7，黑方常立即走 d5 阻断白象。",
    "Evans Gambit": "白方用 b4 引开 c5 象，准备以 c3 和 d4 建立强中心。弃兵的补偿在于出子速度。",
    "Classical Variation": "白方用 c3 为 d4 做准备，黑马到 f6 后威胁 e4。要计算中心交换后双方带先手的着法。"
  },
  "Sicilian Defense": {
    "Modern Variations": "黑方用 d6 控制 e5，并为 c8 象让路。白方若走 d4 换掉 c 兵，就进入开放西西里的争夺。",
    "Najdorf Variation": "黑方的 a6 限制白马或白象进入 b5，也准备在后翼推进 b5。下一步要根据白方布阵决定走 e5 还是 e6。",
    "Dragon Variation": "黑方用 g6 准备 Bg7，瞄准 a1 到 h8 的长斜线。白方常走 Be3 和 Qd2，准备长易位后推进 h 兵。",
    "Accelerated Dragon": "黑方先出 g7 象，保留 d 兵一步到 d5 的机会。白方常用 c4 加强对 d5 的控制。",
    "Scheveningen Variation": "黑方用 d6 和 e6 组成小中心，控制 c5 到 f5 的关键格。白方可利用空间优势发动王翼攻势。",
    "Alapin Variation": "白方用 c3 支持 d4，希望用兵收回中心。黑方可立即用 d5 或 Nf6 攻击 e4。",
    "Taimanov Variation": "黑方结合 e6 和 Nc6，保留 d 兵的选择，常将后放到 c7。要留意白马跳入 b5。",
    "Kan Variation": "黑方结合 e6 和 a6，不急于出后翼马。白方可走 c4 限制 d5，黑方则寻找后翼反击机会。",
    "Classical Variation": "黑方很快出动两匹马控制中心。白方常用 Bg5 牵制 f6 马，增加黑方部署王翼的难度。",
    "Closed": "白方暂不在 d4 换兵，常以 Nc3、g3 和 Bg2 稳步发展，准备在王翼推进 f4。"
  },
  "Ruy Lopez": {
    "Berlin Defense": "黑方用 Nf6 攻击 e4。白方易位后若选择开放中心，可能很快换后，转入讲究兵型和双象的残局。",
    "Morphy Defense": "黑方走 a6 立即询问白象的去向。白方退到 a4 保留压力，换掉 c6 马则会改变黑方兵型。",
    "Exchange Variation": "白方在 c6 换马，令黑方出现叠兵，但让出双象。重点是如何把兵型优势带入残局。",
    "Closed": "黑方用 Be7 准备易位，白方通常先走 Re1 保卫 e4，再以 c3 和 d4 扩张中心。",
    "Open": "黑马吃掉 e4 兵后，白方常用 d4 打开中心。黑方需要让前出的马获得支援。",
    "Marshall Attack": "黑方在白方走 c3 后用 d5 弃兵打开中心，利用白方后翼尚未发展的时机攻击白王。"
  },
  "French Defense": {
    "Advance Variation": "白方用 e5 封锁中心，获得王翼空间。黑方应关注 d4 兵，常配合 c5、Nc6 和 Qb6 一起施压。",
    "Exchange Variation": "双方在 d5 换兵，兵型接近对称。如何抢占开放的 e 线、何时走 c4，是打破平衡的关键。",
    "Winawer Variation": "黑象到 b4 牵制 c3 马，可能在 c3 交换制造叠兵。白方可利用双象和王翼空间反击。",
    "Tarrasch Variation": "白方用 Nd2 保护 e4，避开 Bb4 的牵制，也保留 c3 支持中心的机会。代价是暂时挡住 c1 象。"
  },
  "Caro-Kann Defense": {
    "Advance Variation": "白兵推进到 e5 挤压黑方王翼。黑方常先走 Bf5 再走 e6，避免浅格象被困在兵链里。",
    "Exchange Variation": "白方以 exd5 简化中心。黑方用 c 兵回吃后，双方可分别利用半开放的 e 线和 c 线。",
    "Panov Attack": "白方在交换后走 c4，直接攻击 d5。若形成孤立后兵，白方应争取主动出子，避免被轻易封锁。",
    "Classical Variation": "黑方在 e4 交换后用 Bf5 攻击白马，争取带先手出象。白方可用 Ng3 赶象并准备推进 h 兵。"
  },
  "Queen's Gambit Declined": {
    "Normal Defense": "黑方用 Nf6 加固 d5。白方可以用 Bg5 牵制，也可先在 d5 交换，改变后翼的兵型。",
    "Exchange Variation": "白方在 d5 交换后，常以 b4、b5 进行少数兵进攻，在黑方后翼制造弱兵。",
    "Chigorin Defense": "黑方早出 Nc6，以子力活动代替 c 兵对中心的冲击。要留意黑象到 g4 后的牵制。",
    "Albin Countergambit": "黑方用 e5 邀请白方吃兵，再以 d4 打乱白方发展。白方需要先控制 d 兵再考虑保住多兵。"
  },
  "King's Indian Defense": {
    "Normal Variation": "白方以 e4 和 d4 建立中心。黑方通常先易位，再根据白方的出子选择 e5 或 c5。",
    "Sämisch Variation": "白方用 f3 支持 e4，准备 Be3 并保留王翼兵推进的机会。黑方常从后翼反击。",
    "Fianchetto Variation": "白方也在王翼侧出象，用 g2 象巩固王的防线。黑方可在后翼或中心寻找突破。"
  },
  "Nimzo-Indian Defense": {
    "Rubinstein System": "白方走 e3 准备出象和短易位。若黑象换掉 c3 马，要比较双象潜力与叠兵弱点。",
    "Classical Variation": "白后到 c2，准备在 c3 用后回吃，避免叠兵。黑方可利用白方后早出动的时间推进 d5 或 c5。"
  },
  "English Opening": {
    "King's English Variation": "黑方用 e5 回应 c4，形成颜色对调的西西里结构。白方可利用多出的一步先控制 d5。",
    "Symmetrical Variation": "黑方用 c5 模仿白方的侧翼布局。双方都要注意对手何时用 d 兵打破对称。"
  }
};

export function variationNote(family: string, name: string) {
  const branch = name.slice(family.length + 2).split(",")[0];
  return branch && notes[family]?.[branch];
}
