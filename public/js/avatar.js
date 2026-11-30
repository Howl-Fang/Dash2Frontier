// ── 沿用 Lab5 的代码 ────────────────────────────────────────────────
// 本文件移植自 COMP4021 Lab 5《The Game Room》的 public/scripts/avatar.js。
// 分类、动物名和 emoji 码点与 lab5 完全一致，顺序也保持一致。
//
// 两处必要的改写（因为本项目没有 jQuery）：
//   * lab5 的 populate() 用 jQuery 生成 <optgroup>/<option>，这里改用原生 DOM。
//   * lab5 的 getCode() 返回 HTML 实体字符串（如 "&#128057;"）交给 $().html()
//     解码；这里直接用 String.fromCodePoint() 返回 emoji 字符，可以安全地写进
//     textContent。
// ────────────────────────────────────────────────────────────────────

// 值为 lab5 中 "&#128057;" 形式的十进制码点。
const AVATARS = {
  'Land Animals': {
    Hamster: 128057,
    'Rabbit Face': 128048,
    Rabbit: 128007,
    Hedgehog: 129428,
    Bat: 129415,
    Bear: 128059,
    Koala: 128040,
    Panda: 128060,
    Kangaroo: 129432,
    Badger: 129441,
  },
  Birds: {
    Turkey: 129411,
    Chicken: 128020,
    Rooster: 128019,
    'Hatching Chick': 128035,
    'Baby Chick 1': 128036,
    'Baby Chick 2': 128037,
    Bird: 128038,
    Penguin: 128039,
    Eagle: 129413,
    Duck: 129414,
    Swan: 129442,
    Owl: 129417,
    Peacock: 129434,
    Parrot: 129436,
  },
  'Amphibian/Reptile': {
    Frog: 128056,
    Crocodile: 128010,
    Turtle: 128034,
    Lizard: 129422,
    Snake: 128013,
    'Dragon Head': 128050,
    Dragon: 128009,
    Sauropod: 129429,
    'T-Rex': 129430,
  },
  'Sea Animals': {
    'Spouting Whale': 128051,
    Whale: 128011,
    Dolphin: 128044,
    Fish: 128031,
    'Tropical Fish': 128032,
    Blowfish: 128033,
    Shark: 129416,
    Octopus: 128025,
    'Spiral Shell': 128026,
  },
  Insects: {
    Snail: 128012,
    Butterfly: 129419,
    Bug: 128027,
    Ant: 128028,
    Honeybee: 128029,
    'Lady Beetle': 128030,
    Cricket: 129431,
    Scorpion: 129410,
    Mosquito: 129439,
    Microbe: 129440,
  },
};

// lab5 的兜底头像：&#128683;（no entry）
const FALLBACK = 128683;

export const Avatar = (() => {
  /** 把头像列表填进 <select>；等价于 lab5 的 Avatar.populate()。 */
  const populate = (select) => {
    if (!select) return;
    for (const category of Object.keys(AVATARS)) {
      const group = document.createElement('optgroup');
      group.label = category;
      for (const [name, code] of Object.entries(AVATARS[category])) {
        const option = document.createElement('option');
        option.value = name;
        option.textContent = `${String.fromCodePoint(code)} ${name}`;
        group.append(option);
      }
      select.append(group);
    }
  };

  /** 头像名 -> emoji；等价于 lab5 的 Avatar.getCode()。 */
  const getCode = (name) => {
    for (const category of Object.keys(AVATARS)) {
      if (Object.hasOwn(AVATARS[category], name)) {
        return String.fromCodePoint(AVATARS[category][name]);
      }
    }
    return String.fromCodePoint(FALLBACK);
  };

  return { populate, getCode };
})();
