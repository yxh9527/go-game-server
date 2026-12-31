import { randomInt } from "node:crypto";

// Fictional display names only. Identity, wallet ownership and bot flags stay
// on the original profile. Never consume a draw from the gameplay RNG.
const singleNames = [
  "阿杰 小满 七七 小宇 豆包 小北 阿哲 胖虎 一禾 可乐 阿森 木子 小白 桃子 安安 东东",
  "阿诚 大熊 鱼仔 小唐 一颗糖 阿灿 皮皮 小米团 苏打 小黑 阿布 小七 大橙子 阿远 沐沐",
  "阿峰 林小夏 六六 老许 棉花糖 阿柒 小川 圆仔 海哥 小栗子 老方 小林 奶盖 阿凯 冬冬",
  "阿南 笑笑 小陆 阿飞 三水 桃酥 大头 乐仔 石头 小乔 阿楠 老马 北北 小麦 陈皮 糖豆",
  "小周 老胡 丹丹 子墨 小何 阿洋 小鱼干 小木 阿亮 大毛 丸子 小汤圆 西瓜 阿文 七喜",
  "江南 长安 半夏 云朵 秋水 星野 白露 青山 一帆 初晴 北岸 晚风 南星 微光 林深 安然",
  "山海 晴天 远山 暖阳 一叶 枫桥 竹影 千寻 清欢 花卷 浅夏 听风 星河 阿茶 小岛 飞鸟",
  "拾光 无忧 小城 海风 落日 墨染 白夜 南风 远行 小舟 月牙 橘子 十一 知秋 向阳 木棉",
  "橘子汽水 冰美式 半糖拿铁 抹茶冰 一杯乌龙 柠檬茶 椰子水 芋泥啵啵 青柠 苏打水 热可可",
  "山间小路 雨后天晴 海边散步 春日来信 一路向北 风吹麦浪 蓝色星期天 月亮邮局 等风来",
  "慢半拍 今天早睡 晚点见 先吃饭吧 刚刚好 随便看看 周末见 猫在睡觉 又下雨了 别熬夜",
  "爱喝茶 半个西瓜 一只橘猫 好久不见 早安呀 小熊饼干 偷懒一天 走走停停 差点迟到 见山",
  "随风 不加糖 修车老李 追风少年 乌龙半糖 小羊咩咩 夏天的风 开心果 摸鱼中 午后两点",
  "小鹿 牛奶面包 南城旧事 流浪的鱼 小镇青年 早八人 啤酒花 北方的狼 猫叔 云淡风轻",
  "路过人间 轻舟 无名小卒 海盐芝士 小丸子 迷糊蛋 一抹蓝 风筝 自在 微醺 半杯水 开饭啦",
  "Leo Luna Max Andy 小K 七喜哥 Amy Jack 阿Ken Lily Mia Eric Yuki 阿Q Kiki Ben",
  "Sunny Nora Ryan Milo Ray Nina Ocean Sam 林Sir Coco Tim Echo Neo June 小Z Kai",
  "Alex Alice Allen Anna Aria Aron Bella Blue Bob Bowie Bruce Bruno Cici Chris Chloe",
  "Daisy Dan David Dean Dora Dylan Eden Ella Emi Emma Evan Finn Fox Frank Grace Hana",
  "Ian Iris Ivy Jade James Jane Jean Jenny Jerry Joy Judy Kevin Kitty Kyle Leon Lex",
  "Liam Lucy Luke Maya Mina Momo Nick Noah Owen Penny Peter Rio Roxy Ruby Sean Shiro",
  "Sky Solo Stan Tom Tony Vera Vicky Wade Wendy Will Yoyo Zoe Aki Bobo Juno Rain",
  "小确幸 慢慢来 好困啊 偶尔在线 我在听 一路顺风 改天约 再睡五分 正在放空 好饿呀",
  "老地方 夜猫子 等下班 早点回家 今天周几 忙里偷闲 先喝口水 又是周一 能吃是福 不太会",
  "小透明 听说 一般般 懒得想 过客 独行 迷路了 此时此刻 无糖去冰 小半杯 简简单单",
  "木有烦恼 口袋空空 刚下班 有点甜 好天气 一切随缘 忘了带伞 一碗面 慢悠悠 放晴啦",
].join(" ").split(" ");

// Pair words within one theme. Keep the final strings short enough for
// the table labels, and deduplicate overlaps with the hand-written names.
function buildNicknames(): string[] {
  const pool = new Set(singleNames);
  function combine(left: string, right: string) {
    for (const first of left.split(" ")) {
      for (const last of right.split(" ")) {
        const name = first + last;
        if (name.length <= 6 && !first.endsWith(last[0])) pool.add(name);
      }
    }
  }

  const surnames = "陈 林 王 李 周 杨 刘 吴 赵 张 黄 徐 何 许 郑 孙 朱 胡 郭 唐 高 罗 方 梁 曹 宋 江 蔡 姚 沈 袁 陆 韩 段 孟 夏 姜 邓 秦 白 谢 杜 余 容 施 苏 丁 顾 田 魏 齐 乔 叶 曾 程 肖 范 金 熊";
  const familiar = "杰 亮 哲 凯 宇 航 远 晨 诚 平 飞 林 森 旭 峰 东 明 辉 安 兵 浩 洋 波 斌 乐 军 超 龙 伟 石 川 文 豪 强 勇 轩 阳 达 威 宁 博 瑞 南 北 秋 雨 星 风 蓝 朗 俊 帆 皓 恒 涛 云 鹏 雷 山 成 坤 海 竹 霖 辰 锐 松 嘉 锦";
  const friends = "桃 夏 芝 月 晴 米 暖 鹿 雪 鱼 甜 柚 柠 莉 叶 汐 橙 桐 冰 兰 悠 茶 梅 果 玉 贝 柳 柔 夕 糖 圆 薇 青 琪 雅 芽 梨 盼 萱 芊 梦 可 依 心 悦 艺 鹊 巧 珊 丫 琳 莹 萌 朵 颖 瑶 彤";
  combine("老 小 大 隔壁老 隔壁小", surnames);
  combine("阿 小 大", familiar);
  combine("阿 小", friends);
  combine(familiar, "哥 仔 同学 师傅 大叔 不熬夜 在路上");
  combine(friends, "子 子呀 同学 酱 儿 宝 在摸鱼");
  combine(surnames, "同学 先生 师傅 小哥 大叔 小满 小七 小鱼 小米 小北 小白 一一 小雨 小乐 二哥 可可 小花 大宝 小胖 小宇 小夏 小安");
  for (const word of (friends + " " + familiar).split(" ")) pool.add(word + word);

  combine(
    "夏日 冬日 秋日 春日 傍晚 清晨 黄昏 雨天 晴天 阴天 周末 假日 午后 晚间 今晚 明天 今天 早起 下班 放学 睡前 周五 周六 周日 明早 今早 天亮 日落",
    "去钓鱼 去看海 去散步 去爬山 去兜风 去吹风 去露营 去跑步 去旅行 去赶海 去打球 去骑车 去看雪 去看花 去听歌 去喝茶 吃面 看风景 散步 听歌 看云 拍照 喝咖啡 看电影 遛狗 追剧 摸鱼 见一面 吃火锅",
  );
  combine(
    "一杯 半杯 冰镇 加冰 少冰 微糖 半糖 无糖 大杯 双份 来杯 想喝 爱喝 只喝 不喝 续杯 再来杯 一口",
    "拿铁 美式 摩卡 咖啡 冷萃 可可 柠檬茶 奶茶 红茶 绿茶 乌龙茶 普洱 花茶 茉莉茶 桂花茶 龙井 青茶 白茶 铁观音 椰汁 椰奶 果茶 葡萄汁 西瓜汁 苹果汁 橙汁 酸梅汤 牛奶 豆浆 汽水 可乐 苏打水 柚子茶 乌龙 气泡水 冰茶",
  );
  combine(
    "草莓 蓝莓 橘子 蜜桃 芒果 葡萄 抹茶 柠檬 香草 巧克力 红豆 焦糖 南瓜 芝士 奶油 海盐 可可 榛子 栗子 芋泥 椰香 桂花 苹果 西柚 香蕉 菠萝 桃子 青提 花生 蜂蜜 绿豆 黄桃 青柠 樱桃 椰子",
    "布丁 蛋糕 小蛋糕 冰淇淋 奶冻 曲奇 甜甜圈 泡芙 糯米糍 奶酪 松饼 冰沙 雪糕 酸奶 小饼干 吐司 面包 软糖 派 夹心 小方 麻薯 甜筒 拿铁",
  );
  combine(
    "爱笑的 贪吃的 困困的 迷路的 快乐的 沉默的 慢热的 发呆的 淘气的 早起的 夜游的 爱困的 会飞的 偷懒的 迟到的 放空的 奔跑的 听歌的 散步的 戴帽的 打盹的 看海的 追风的 怕冷的 胆小的 温柔的 安静的 发光的 躺平的 懒懒的",
    "橘猫 花猫 小猫 狸猫 白猫 黑猫 猫咪 小狗 柴犬 小熊 熊猫 小鹿 狐狸 刺猬 树懒 企鹅 海豹 小鱼 鲸鱼 海豚 金鱼 乌龟 蜗牛 小兔 兔子 考拉 松鼠 柯基 二哈 小猪 水獭 羊驼 小羊 浣熊 河马 小象 龙猫 仓鼠 猫头鹰 麻雀 小鸟",
  );
  combine(
    "一只 那只 这只 路过的 隔壁的 山里的 林间的 远方的 窗边的 屋顶的 院里的 海边的 城里的 随风的 夏天的 秋天的 冬天的 春天的 月光下 雨中的",
    "猫 小狐狸 小熊 猫头鹰 小兔子 萤火虫 小松鼠 喜鹊 蝴蝶 海鸥 飞鸟 小麻雀 燕子 小刺猬 小蜗牛 小青蛙 小白兔 小鸭子 小橘猫 小花猫 蝉 鹿 白鸽 小黄狗 纸飞机 风筝",
  );
  combine(
    "江边 河边 山间 湖边 小城 巷口 海边 南城 北城 城南 城北 远山 西山 东海 西湖 江南 南山 长街 山谷 林间 山野 南方 北方 小镇 古城 月下 深秋 夏夜 清晨 傍晚 三月 四月 六月 七月 九月 十月 四季 盛夏 初夏 仲夏 初冬 暮春 早春",
    "的风 的雨 的猫 的云 的月亮 的晚霞 的故事 的星星 的落日 的日出 的灯火 的微光 的小路 的阳光 的花店 的小店 的树 的少年 的咖啡 的回忆",
  );
  combine(
    "轻舟 孤舟 扁舟 渔舟 白云 流云 白鹭 飞鸟 晚风 清风 微风 南风 东风 春风 长风 山风 晨风 秋风 海风 月光 星光 晨光 夕阳 落日 晚霞 细雨 烟雨 春雨 秋雨 初雪 灯火",
    "入梦 过江 过桥 过山 来时 向北 向南 在路上 入画 归来 如故 依旧 半卷 知我 正好 随行 无声 未眠 入怀 落满山 映江南 伴我行",
  );
  combine(
    "星 野 雨 江 木 云 初 青 若 予 亦 子 沐 念 之 晓 安 清 逸 小 明 朝 一 南 景 以 向 今 林 晚 时 思 余 言 可 程 凌 知",
    "辰 星 川 泽 沐 凡 夏 秋 竹 阳 风 然 宁 言 白 远 岚 林 禾 晨 初 安 和 平 南 青 夕 月 涵 晴 恬 乐 悠 帆 轩 航 城",
  );
  combine(
    "大米 小麦 土豆 番茄 年糕 肉包 饺子 橙子 桃子 小熊 西瓜 苹果 橘子 柚子 芋圆 小鱼 小猫 小狗 奶糖 小羊 松鼠 奶茶 咖啡 小丸子 栗子 布丁 花卷 豆包 饭团 椰子 冬瓜 小葵 小鹿 可乐 团子",
    "同学 哥 酱 先生 叔叔 队长 小姐 大王 大叔 选手 小朋友 先森 不加糖 在路上 爱睡觉 去旅行 不熬夜 今天休息 在摸鱼",
  );
  combine(
    "想吃 爱吃 来份 一份 半份 多来点 不吃 只吃 再来份 最爱",
    "米线 馄饨 火锅 烤鱼 饺子 小笼包 叉烧饭 牛肉面 螺蛳粉 炒饭 蛋炒饭 凉皮 肠粉 肉夹馍 拉面 炸鸡 咖喱饭 煎饼 甜品 水果 沙拉 鸡翅 烧烤 糖葫芦 冰粉 烤红薯 麻辣烫 薯条 披萨 寿司 面包 汤圆 豆花 锅贴 烤串 橘子 蛋挞 蛋糕 西瓜",
  );
  return [...pool];
}

const nicknames = buildNicknames();
const recentLimit = 1024;
const recentByRoom = new WeakMap<object, Set<string>>();
const recentOnServer = new Set<string>();

function remember(recent: Set<string>, name: string) {
  recent.add(name);
  if (recent.size > recentLimit) recent.delete(recent.values().next().value!);
}

// Only apply this check to confirmed robot profiles from an earlier release.
export function needsRobotNickname(name: unknown): boolean {
  return typeof name !== "string" || !name.trim() || /^bot\d*$/i.test(name.trim());
}

// Reserve each choice immediately, including during a batch of arrivals.
export function createRobotNamePicker(occupied: Iterable<unknown>, room?: object): () => string {
  const recent = room && (recentByRoom.get(room) ?? new Set<string>());
  if (room && recent) recentByRoom.set(room, recent);
  const used = new Set<string>();
  for (const name of occupied) {
    if (typeof name === "string") used.add(name.trim().toLowerCase());
  }
  return () => {
    const start = randomInt(nicknames.length);
    for (let i = 0; i < nicknames.length; i++) {
      const name = nicknames[(start + i) % nicknames.length];
      const key = name.toLowerCase();
      if (used.has(key) || recent?.has(key) || recentOnServer.has(key)) continue;
      used.add(key);
      if (recent) remember(recent, key);
      remember(recentOnServer, key);
      return name;
    }
    // If every name is occupied or recent, prefer uniqueness at the table.
    for (const name of nicknames) {
      const key = name.toLowerCase();
      if (!used.has(key)) {
        used.add(key);
        return name;
      }
    }
    return nicknames[start];
  };
}
