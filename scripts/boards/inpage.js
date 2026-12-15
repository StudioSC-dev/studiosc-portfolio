/**
 * Fidelity measurement, injected into every board and site page before its
 * own scripts run (Playwright addInitScript). It defines window.__fidelity:
 *
 * - a motion recorder: every CSS animation and transition that starts, and
 *   every Web Animations effect, is noted with its name, duration, element
 *   and the direction it moves in as played (reversed playback included);
 * - settle(): ends every finite animation at its final state and parks
 *   endless ones at their start, so a capture never depends on timing;
 * - measure(): boxes, type, colour, copy, image frames and colour tokens of
 *   the rows it is given.
 *
 * The same code measures the board and the site, so both are read alike.
 */
(() => {
  if (window.__fidelity) return;

  const records = [];
  /** Every animation already noted, so a sweep never notes one twice. */
  const seen = new WeakSet();
  let recording = true;
  /**
   * A number for each element, the same for the page's life, so a frame
   * row's element can be told apart from another's, and a motion's frame
   * from the one finally measured (PRV-34).
   */
  const ids = new WeakMap();
  let nextId = 0;
  const idOf = (el) => {
    if (!ids.has(el)) ids.set(el, ++nextId);
    return ids.get(el);
  };
  /** The ids of an element's ancestors, nearest first. */
  const pathOf = (el) => {
    const out = [];
    for (let p = el.parentElement; p; p = p.parentElement) out.push(idOf(p));
    return out;
  };

  const round = (n, d = 2) => {
    const f = 10 ** d;
    return Math.round(n * f) / f;
  };

  // Colours, normalised through a canvas to rgba() in sRGB, 8 bits each.
  let ctx = null;
  const colour = (value) => {
    if (!value || value === "none") return "none";
    if (!ctx) {
      const c = document.createElement("canvas");
      c.width = 1;
      c.height = 1;
      ctx = c.getContext("2d", { willReadFrequently: true });
    }
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${round(a / 255, 3)})`;
  };

  const isColour = (value) =>
    value !== "" &&
    !value.includes("var(") &&
    CSS.supports("color", value) &&
    !/^(inherit|initial|unset|revert|currentcolor)$/i.test(value);

  // --- motion -------------------------------------------------------------

  const parseTranslate = (t) => {
    if (!t || t === "none") return null;
    let x = 0;
    let y = 0;
    let found = false;
    const num = (s) => parseFloat(s);
    let m;
    const both = /translate(?:3d)?\(\s*([^,)]+)(?:,\s*([^,)]+))?/g;
    while ((m = both.exec(t))) {
      x += num(m[1]);
      if (m[2]) y += num(m[2]);
      found = true;
    }
    const tx = /translateX\(\s*([^)]+)\)/g;
    while ((m = tx.exec(t))) {
      x += num(m[1]);
      found = true;
    }
    const ty = /translateY\(\s*([^)]+)\)/g;
    while ((m = ty.exec(t))) {
      y += num(m[1]);
      found = true;
    }
    const mx = /matrix\(([^)]+)\)/.exec(t);
    if (mx) {
      const p = mx[1].split(",").map(num);
      x += p[4];
      y += p[5];
      found = true;
    }
    return found && (x !== 0 || y !== 0) ? { x, y } : null;
  };

  const signs = (v) =>
    `${v.x > 0 ? "x+" : v.x < 0 ? "x-" : ""}${
      v.y > 0 ? "y+" : v.y < 0 ? "y-" : ""
    }`;

  /** A length in px: px, viewport units or a percentage of the viewport. */
  const px = (value, unit) => {
    const v = parseFloat(value);
    const vw = innerWidth / 100;
    const vh = innerHeight / 100;
    switch (unit) {
      case "vw":
        return v * vw;
      case "vh":
        return v * vh;
      case "vmax":
        return v * Math.max(vw, vh);
      case "vmin":
        return v * Math.min(vw, vh);
      case "%":
        return ((v / 100) * Math.hypot(innerWidth, innerHeight)) / Math.SQRT2;
      default:
        return v;
    }
  };

  /** A circle() clip: its radius in px and its centre, when given in px. */
  const circle = (value) => {
    const m =
      /circle\(\s*(-?[\d.]+)(px|%|vw|vh|vmax|vmin)?(?:\s+at\s+(-?[\d.]+)px\s+(-?[\d.]+)px)?/.exec(
        value || ""
      );
    if (!m) return null;
    return {
      r: px(m[1], m[2]),
      at: m[3] === undefined ? null : [parseFloat(m[3]), parseFloat(m[4])],
    };
  };

  /** Whether the animation plays its keyframes last to first. */
  const backwardsOf = (anim) => {
    const t = anim.effect.getTiming ? anim.effect.getTiming() : {};
    return (
      (t.direction === "reverse" || t.direction === "alternate-reverse") !==
      anim.playbackRate < 0
    );
  };

  /** The keyframes in the order the animation plays them. */
  const played = (anim) => {
    const frames = anim.effect.getKeyframes();
    return backwardsOf(anim) ? [...frames].reverse() : frames;
  };

  /** The eased progress of `easing` at the fraction `t`, on no element. */
  const eased = (easing, t) => {
    const effect = new KeyframeEffect(null, null, {
      duration: 1,
      easing: easing || "linear",
      fill: "both",
    });
    const probe = new Animation(effect, null);
    probe.currentTime = t;
    return Number(effect.getComputedTiming().progress);
  };

  /**
   * Whether an animation that changes opacity fades: its opacity, eased as
   * it plays, comes visibly between its first and last values, as a
   * crossfade does. One that holds its first opacity and then snaps to its
   * last (a stepped easing) is a cut, whatever its duration (PRV-39). Where
   * the easing lands on a keyframe its value is taken as written, not
   * interpolated, and a value within one 8-bit alpha level of either end
   * draws as that end, so neither rounding error nor a near-step easing
   * passes for a fade.
   */
  const fadesSmoothly = (anim) => {
    const frames = anim.effect
      .getKeyframes()
      .filter((k) => k.opacity !== undefined);
    if (frames.length < 2) return true;
    const values = frames.map((k) => parseFloat(k.opacity));
    const lo = Math.min(values[0], values[values.length - 1]);
    const hi = Math.max(values[0], values[values.length - 1]);
    const level = 1 / 255;
    const easing = anim.effect.getTiming().easing;
    for (let i = 1; i < 100; i++) {
      const p = eased(easing, i / 100);
      let k = 0;
      while (k < frames.length - 2 && frames[k + 1].computedOffset < p) k++;
      const [a, b] = [frames[k].computedOffset, frames[k + 1].computedOffset];
      const local = Math.min(1, Math.max(0, b > a ? (p - a) / (b - a) : 1));
      const e = eased(frames[k].easing, local);
      const at =
        e === 0
          ? values[k]
          : e === 1
            ? values[k + 1]
            : values[k] + (values[k + 1] - values[k]) * e;
      if (at > lo + level && at < hi - level) return true;
    }
    return false;
  };

  /**
   * Where an animation moves its element, from its keyframes as played,
   * its opacity aside.
   */
  const moves = (frames) => {
    const parts = [];
    const clips = frames.filter((k) => k.clipPath && k.clipPath !== "none");
    if (clips.length) {
      const a = circle(clips[0].clipPath);
      const b = circle(clips[clips.length - 1].clipPath);
      if (a && b) {
        // A reveal grows from, or shrinks into, the control under its centre.
        const verb = b.r > a.r ? "grow" : b.r < a.r ? "shrink" : "hold";
        const at = (b.r >= a.r ? a : b).at;
        const control = at
          ? [
              ...document.querySelectorAll("button, a[href], [role=button]"),
            ].find((c) => {
              const r = c.getBoundingClientRect();
              return (
                at[0] >= r.left &&
                at[0] <= r.right &&
                at[1] >= r.top &&
                at[1] <= r.bottom
              );
            })
          : null;
        parts.push(
          control
            ? `${verb}@${control.tagName.toLowerCase()}[${(control.getAttribute("aria-label") || control.textContent || "").trim()}]`
            : `${verb}@point`
        );
      } else {
        parts.push("wipe");
      }
    }
    const first = frames[0];
    const last = frames[frames.length - 1];
    if (first && last) {
      const start = parseTranslate(first.transform);
      const end = parseTranslate(last.transform);
      if (start) parts.push(`enter ${signs(start)}`);
      else if (end) parts.push(`exit ${signs(end)}`);
      else {
        const mid = frames
          .map((k) => parseTranslate(k.transform))
          .find(Boolean);
        if (mid) parts.push(`via ${signs(mid)}`);
        else if (frames.some((k) => /rotate|scale/.test(k.transform || "")))
          parts.push("turn");
      }
    }
    return parts;
  };

  /**
   * How an animation changes its element's opacity, from its keyframes as
   * played: a fade or, if it does not fade, a cut, in or out; or nothing.
   */
  const opacityOf = (frames, smooth) => {
    const first = frames[0];
    const last = frames[frames.length - 1];
    if (!first || !last) return null;
    const o0 = first.opacity === undefined ? null : parseFloat(first.opacity);
    const o1 = last.opacity === undefined ? null : parseFloat(last.opacity);
    if (o0 === null || o1 === null || o0 === o1) return null;
    return `${smooth ? "fade" : "cut"}-${o0 < o1 ? "in" : "out"}`;
  };

  /** Where an animation moves its element and how it changes its opacity. */
  const direction = (parts, frames, smooth) =>
    [...parts, opacityOf(frames, smooth)].filter(Boolean).join(" ") || "none";

  /**
   * Notes one animation, once. Where it moves is read as it starts and read
   * again when the record is taken if the page has turned it round since
   * (reverse() or a negative rate straight after animate() or play()).
   * Whether it fades or cuts is read when the record is taken, from its
   * timing and keyframes as they then stand: a page can change an easing
   * after the animation starts.
   */
  const record = (anim, el, pseudo, name, provisional = false) => {
    if (!anim || !anim.effect || seen.has(anim)) return;
    seen.add(anim);
    if (!recording) return;
    records.push({
      el,
      pseudo,
      name,
      anim,
      provisional,
      backwards: backwardsOf(anim),
      moves: moves(played(anim)),
      fades: anim.effect.getKeyframes().some((k) => k.opacity !== undefined),
    });
  };

  /** A record's duration and direction as the animation now stands. */
  const asPlayed = (rec) => {
    const timing = rec.anim.effect.getComputedTiming();
    const frames = played(rec.anim);
    return {
      duration: round(Number(timing.duration) || 0, 1),
      direction: direction(
        backwardsOf(rec.anim) === rec.backwards ? rec.moves : moves(frames),
        frames,
        fadesSmoothly(rec.anim)
      ),
    };
  };

  const nameOf = (anim) =>
    anim.animationName ||
    (anim.transitionProperty
      ? `transition:${anim.transitionProperty}`
      : `animate:${anim.id || "effect"}`);

  /** Animations no event announced (Web Animations, or a missed start). */
  const sweep = () => {
    for (const anim of document.getAnimations()) {
      if (seen.has(anim) || anim.playState === "finished") continue;
      const effect = anim.effect;
      const pseudo = (effect && effect.pseudoElement) || "";
      const el = (effect && effect.target) || document.documentElement;
      record(anim, el, pseudo, nameOf(anim));
    }
  };

  // Element.animate starts no CSS event: note it as it starts.
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (...args) {
    const anim = animate.apply(this, args);
    const opts = args[1];
    const pseudo =
      (opts && typeof opts === "object" && opts.pseudoElement) || "";
    record(anim, this, pseudo, nameOf(anim));
    return anim;
  };

  // An Animation built by hand starts with play(), and no event: note it
  // there, before a short one can finish ahead of any sweep.
  const play = Animation.prototype.play;
  Animation.prototype.play = function (...args) {
    const out = play.apply(this, args);
    const effect = this.effect;
    if (effect && effect.target)
      record(this, effect.target, effect.pseudoElement || "", nameOf(this));
    return out;
  };

  /** Pauses an animation at the fraction `at` of its active duration. */
  const holdAt = (a, at) => {
    const t = a.effect.getComputedTiming();
    a.pause();
    a.currentTime = (Number(t.delay) || 0) + Number(t.activeDuration) * at;
  };
  const finite = (a) =>
    a.effect && Number.isFinite(a.effect.getComputedTiming().endTime);

  // The view transition the page started last, while it runs: its
  // pseudo-elements and their animations exist only once it is ready.
  let transition = null;
  /** Per transition: settles once its animations are noted and confirmed. */
  const playing = new WeakMap();
  /**
   * Transition animations seen to play: finished before teardown, or still
   * live two frames after ready.
   */
  const ran = new WeakSet();
  /** The fraction an in-flight capture holds the next transition at. */
  let armed = null;
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  /**
   * A transition, once ready: its pseudo-elements' animations are noted the
   * moment they exist, so none (the UA's short group animation most of all)
   * can finish before a sweep sees it, and held at once when an in-flight
   * capture armed a hold, so none can finish before the capture. The notes
   * are provisional: one counts once its animation finished before the
   * transition was torn down (a short one, not held: teardown cancels it to
   * idle afterwards), or is still live two frames on or when the record is
   * taken. A reveal the page skips once it is ready never plays: its
   * animations are cancelled before any of that, which rejects their
   * finished promise.
   */
  const onReady = async () => {
    const anims = document
      .getAnimations()
      .filter((a) =>
        ((a.effect && a.effect.pseudoElement) || "").startsWith(
          "::view-transition"
        )
      );
    for (const a of anims)
      record(
        a,
        document.documentElement,
        a.effect.pseudoElement,
        nameOf(a),
        true
      );
    for (const a of anims)
      a.finished.then(
        () => ran.add(a),
        () => {}
      );
    if (armed !== null) {
      const at = armed;
      armed = null;
      for (const a of anims)
        if (a.playState === "running" && finite(a)) holdAt(a, at);
    }
    await frame();
    await frame();
    for (const a of anims) if (a.playState !== "idle") ran.add(a);
  };
  const startViewTransition = Document.prototype.startViewTransition;
  if (startViewTransition)
    Document.prototype.startViewTransition = function (...args) {
      const t = startViewTransition.apply(this, args);
      transition = t;
      const done = () => {
        if (transition === t) transition = null;
      };
      t.finished.then(done, done);
      playing.set(
        t,
        t.ready.then(onReady, () => {})
      );
      return t;
    };

  const note = (event) => {
    if (!recording) return;
    const name = event.animationName || event.propertyName;
    if (!name || name.startsWith("-ua-")) return;
    const pseudo = event.pseudoElement || "";
    const pool = pseudo
      ? document
          .getAnimations()
          .filter((a) => a.effect && a.effect.pseudoElement === pseudo)
      : event.target.getAnimations();
    const anim = pool.find(
      (a) => !seen.has(a) && (a.animationName || a.transitionProperty) === name
    );
    record(
      anim,
      event.target,
      pseudo,
      event.animationName ? name : `transition:${name}`
    );
  };
  document.addEventListener("animationstart", note, true);
  document.addEventListener("transitionrun", note, true);

  // --- rows and keys ------------------------------------------------------

  /**
   * While motion is taken, the elements a recorded fade not yet settled
   * fades: the last step's own. Such a fade holds its element at opacity 0
   * before it begins (a fade-in) or once it has ended (a fade-out), so the
   * keys read from the page then would hang on how far a slow host got
   * before the take; its element is a key throughout instead, as it is
   * mid-fade on a quiet host. A fade an earlier step's settle() finished has
   * ended on every host, and its element is read as it ended (PRV-39).
   */
  let fading = null;

  /** Whether only fades hide the element: all that sits at opacity 0 fades. */
  const onlyFaded = (el) => {
    if (!fading) return false;
    for (let e = el; e; e = e.parentElement)
      if (Number(getComputedStyle(e).opacity) === 0 && !fading.has(e))
        return false;
    return true;
  };

  const visible = (el) => {
    if (!el.isConnected) return false;
    if (
      el.checkVisibility &&
      (!el.checkVisibility({ visibilityProperty: true }) ||
        (!el.checkVisibility({ opacityProperty: true }) && !onlyFaded(el)))
    )
      return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };

  /** The elements a row selector matches, its excluded children removed. */
  const rowElements = (row) =>
    [...document.querySelectorAll(row.selector)].filter(visible);

  const excludedFor = (row) =>
    (row.exclude || []).flatMap((s) => [...document.querySelectorAll(s)]);

  /**
   * Key elements of a row, by category, in document order. A row's named
   * keys (its own selectors, such as the range's peek frames) come first.
   */
  const keysOf = (els, excluded, categories, named = []) => {
    const seen = new Set();
    const out = [];
    const take = (selector) => {
      const found = [];
      for (const root of els) {
        const list = root.matches(selector) ? [root] : [];
        list.push(...root.querySelectorAll(selector));
        for (const el of list) {
          if (seen.has(el) || !visible(el)) continue;
          if (excluded.some((x) => x === el || x.contains(el))) continue;
          seen.add(el);
          found.push(el);
        }
      }
      return found.sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
      );
    };
    for (const [name, selector] of named) {
      const [el] = take(selector);
      if (el) out.push({ key: name, cat: "frame", el });
    }
    for (const [cat, selector] of categories) {
      let index = 0;
      for (const el of take(selector))
        out.push({ key: `${cat}:${index++}`, cat, el });
    }
    return out;
  };

  const family = (value) => {
    const first = value
      .split(",")[0]
      .trim()
      .replace(/^["']|["']$/g, "");
    // next/font names a face "__Red_Hat_Display_1a2b3c"; the board names it
    // "Red Hat Display".
    const m = /^__(.+?)(?:_Fallback)?_[0-9a-f]{6,}$/.exec(first);
    return (m ? m[1].replace(/_/g, " ") : first).toLowerCase();
  };

  const sides = (cs, prop) => {
    const v = ["Top", "Right", "Bottom", "Left"].map((s) => prop(cs, s));
    return v.every((x) => x === v[0]) ? v[0] : v.join(" / ");
  };

  const border = (cs) =>
    sides(cs, (c, s) => {
      const w = parseFloat(c[`border${s}Width`]) || 0;
      const style = c[`border${s}Style`];
      if (!w || style === "none" || style === "hidden") return "none";
      return `${round(w)}px ${style} ${colour(c[`border${s}Color`])}`;
    });

  const radius = (cs) =>
    [
      cs.borderTopLeftRadius,
      cs.borderTopRightRadius,
      cs.borderBottomRightRadius,
      cs.borderBottomLeftRadius,
    ].every((r) => r === cs.borderTopLeftRadius)
      ? cs.borderTopLeftRadius
      : [
          cs.borderTopLeftRadius,
          cs.borderTopRightRadius,
          cs.borderBottomRightRadius,
          cs.borderBottomLeftRadius,
        ].join(" / ");

  const label = (el) =>
    (
      el.getAttribute("aria-label") ||
      el.getAttribute("alt") ||
      el.textContent ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);

  const keyData = (k, origin) => {
    const r = k.el.getBoundingClientRect();
    const cs = getComputedStyle(k.el);
    const size = parseFloat(cs.fontSize);
    const data = {
      key: k.key,
      label: label(k.el),
      box: [
        round(r.left + scrollX - origin.x),
        round(r.top + scrollY - origin.y),
        round(r.width),
        round(r.height),
      ],
      color: colour(cs.color),
      background: colour(cs.backgroundColor),
      border: border(cs),
      radius: radius(cs),
    };
    // Change detection only, never compared with a board: what a control
    // selects and which picture a frame holds.
    const aria = [
      "aria-pressed",
      "aria-selected",
      "aria-current",
      "aria-checked",
    ]
      .map((a) => (k.el.hasAttribute(a) ? `${a}=${k.el.getAttribute(a)}` : ""))
      .filter(Boolean)
      .join(" ");
    if (aria) data.aria = aria;
    if (k.cat === "image" || k.cat === "frame") {
      if (k.cat === "image") data.src = photoOf(k.el);
      data.ratio = round(r.width / r.height, 4);
    } else {
      data.type = {
        family: family(cs.fontFamily),
        size: round(size, 3),
        lineHeight:
          cs.lineHeight === "normal"
            ? "normal"
            : round(parseFloat(cs.lineHeight), 3),
        tracking:
          cs.letterSpacing === "normal"
            ? 0
            : round(parseFloat(cs.letterSpacing) / size, 5),
        weight: Number(cs.fontWeight),
      };
    }
    return data;
  };

  const blockOf = (node) => {
    let el = node.parentElement;
    // A boxless wrapper (display: contents) is no boundary: its text runs
    // on with its neighbours' (PRV-46).
    while (el) {
      const d = getComputedStyle(el).display;
      if (!d.startsWith("inline") && d !== "contents") break;
      el = el.parentElement;
    }
    return el;
  };

  /**
   * A row's visible text, whitespace normalised, child rows left out. An
   * element with `display: contents` has no box of its own, so it is read
   * through: its children count as shown or not on their own (PRV-46).
   */
  const copyOf = (els, excluded, held = [], marks = null) => {
    let text = "";
    let lastBlock = null;
    for (const root of els) {
      // A root that is a held frame, or inside one, reads as nothing: the
      // walker never offers its root to acceptNode (PRV-34 fix #10).
      if (held.some((x) => x === root || x.contains(root))) continue;
      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
        {
          acceptNode(node) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              const tag = node.tagName;
              if (tag === "BR") return NodeFilter.FILTER_ACCEPT;
              // A list row (PRV-35) reads as its marker, its text left out.
              if (marks && marks.has(node)) return NodeFilter.FILTER_ACCEPT;
              if (
                tag === "SCRIPT" ||
                tag === "STYLE" ||
                tag === "TEMPLATE" ||
                excluded.some((x) => x === node) ||
                held.some((x) => x === node) ||
                (!visible(node) &&
                  getComputedStyle(node).display !== "contents")
              )
                return NodeFilter.FILTER_REJECT;
              return NodeFilter.FILTER_SKIP;
            }
            // Text straight inside a boxless wrapper is judged on its own:
            // the wrapper's visibility, and whether it renders (PRV-46).
            const parent = node.parentElement;
            if (parent && getComputedStyle(parent).display === "contents") {
              if (getComputedStyle(parent).visibility !== "visible")
                return NodeFilter.FILTER_REJECT;
              const range = document.createRange();
              range.selectNodeContents(node);
              if (
                node.data.trim() &&
                ![...range.getClientRects()].some(
                  (r) => r.width > 0 && r.height > 0
                )
              )
                return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
          },
        }
      );
      let n;
      while ((n = walker.nextNode())) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          if (marks && marks.has(n)) {
            text += ` ${marks.get(n)} `;
            lastBlock = null;
            let last = n;
            while (last.lastChild) last = last.lastChild;
            walker.currentNode = last;
            continue;
          }
          // A line break reads as a space.
          text += " ";
          continue;
        }
        if (!n.data.trim()) continue;
        const block = blockOf(n);
        if (block !== lastBlock) text += " ";
        lastBlock = block;
        text += n.data;
      }
      text += " ";
      lastBlock = null;
    }
    return text.replace(/\s+/g, " ").trim();
  };

  /**
   * The elements a frame row's selector matches in a row: the row's own
   * elements and their descendants, child rows left out. Every match counts,
   * shown or not, so a selector that picks two is caught.
   */
  const frameMatches = (els, excluded, selector) => {
    const found = [];
    for (const root of els) {
      const list = root.matches(selector) ? [root] : [];
      list.push(...root.querySelectorAll(selector));
      for (const el of list) {
        if (found.includes(el)) continue;
        if (excluded.some((x) => x === el || x.contains(el))) continue;
        found.push(el);
      }
    }
    return found;
  };

  /**
   * A row's frame rows (PRV-34): for each, how many elements its selector
   * matches and, when it is exactly one, whether it is shown (a hidden one
   * is flagged and goes no further), that element's id and its ancestors'
   * (idOf, pathOf), its box (relative to the row, as keys are), the key it
   * is (null when it is none), the keys inside it and the keys it is
   * inside (its ancestors). `frameCopy` is the
   * row's copy without every frame that matched once, and `keyEls` each
   * key's element id, which motion is bound to.
   */
  const frameData = (el, keys, origin) => {
    const r = el.getBoundingClientRect();
    const hit = keys.find((k) => k.el === el);
    return {
      el: idOf(el),
      path: pathOf(el),
      box: [
        round(r.left + scrollX - origin.x),
        round(r.top + scrollY - origin.y),
        round(r.width),
        round(r.height),
      ],
      key: hit ? hit.key : null,
      inner: keys
        .filter((k) => k.el !== el && el.contains(k.el))
        .map((k) => k.key),
      outer: keys
        .filter((k) => k.el !== el && k.el.contains(el))
        .map((k) => k.key),
    };
  };

  /**
   * A frame row on a list (PRV-46): `list` asks for every element a selector
   * matches (two or more) to be measured, in order, as `list`; `nth` with
   * `of` takes the nth of exactly `of` matches as the one frame, and a
   * different count is reported as the count.
   */
  const framesOf = (row, els, excluded, keys, origin) => {
    const frames = {};
    const held = [];
    for (const f of row.frames) {
      let found = frameMatches(els, excluded, f.selector);
      if (f.list) {
        // What a rows-omitted row left out is not drawn, nor is what does
        // not render (a filtered card): neither is a frame. A list under a
        // board loop is recorded at any length from one, since a filter can
        // leave it one card (PRV-46).
        found = found.filter(
          (el) => !el.closest("[data-fidelity-omit]") && visible(el)
        );
        if (found.length < (f.loop ? 1 : 2)) {
          frames[f.id] = { count: found.length };
          continue;
        }
        frames[f.id] = {
          count: found.length,
          list: found.map((el) => frameData(el, keys, origin)),
        };
        held.push(...found);
        continue;
      }
      // A list's site frames (PRV-46) are the matches that render, as the
      // board's are: a card a filter hid is not one.
      if (f.nth !== undefined) found = found.filter((el) => visible(el));
      if (f.nth !== undefined && found.length !== f.of) {
        frames[f.id] = { count: found.length, of: f.of };
        continue;
      }
      if (f.nth === undefined && found.length !== 1) {
        frames[f.id] = { count: found.length };
        continue;
      }
      const el = f.nth === undefined ? found[0] : found[f.nth];
      if (!visible(el)) {
        frames[f.id] = { count: 1, hidden: true };
        continue;
      }
      frames[f.id] = { count: 1, ...frameData(el, keys, origin) };
      held.push(el);
    }
    return {
      frames,
      frameCopy: copyOf(els, excluded, held),
      keyEls: Object.fromEntries(keys.map((k) => [k.key, idOf(k.el)])),
    };
  };

  /** A list's count line (PRV-35): "N posts", or "n of N posts" filtered. */
  const COUNT_LINE = /^\d+ posts$|^\d+ of \d+ posts$/;

  /**
   * The post a title link names (PRV-35): its path on this site, or null
   * with why it names none (a fragment, this page, another site or an
   * address that does not resolve).
   */
  const postOf = (link) => {
    const raw = (link.getAttribute("href") || "").trim();
    if (!raw || raw.startsWith("#")) return { post: null, why: "a fragment" };
    let url;
    try {
      url = new URL(raw, location.href);
    } catch {
      return { post: null, why: "an address that does not resolve" };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:")
      return { post: null, why: "an address that does not resolve" };
    if (url.origin !== location.origin)
      return { post: null, why: "another site" };
    if (url.pathname === location.pathname)
      return { post: null, why: "this page" };
    return { post: url.pathname.replace(/\/+$/, "") || "/", why: null };
  };

  /** The box of an element's rendered text, relative to the row, or null. */
  const textBox = (el, origin) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter(
      (r) => r.width > 0 && r.height > 0
    );
    if (!rects.length) return null;
    const x = Math.min(...rects.map((r) => r.left));
    const y = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return [
      round(x + scrollX - origin.x),
      round(y + scrollY - origin.y),
      round(right - x),
      round(bottom - y),
    ];
  };

  /**
   * What a capped list (PRV-12, D18b) needs of a row: its own borders and
   * paint (and its inline style, which names a border the committed board
   * leaves unresolved), the text of each key in it that holds no other key,
   * and its copy with each of those keys read as a marker (\u0003<n>\u0003),
   * boxless wrappers included, so the rest of the row's text is kept.
   */
  const cappedRow = (el, inside, excluded) => {
    const rcs = getComputedStyle(el);
    const leaf = inside.map(
      (k) => !inside.some((o) => o !== k && k.el.contains(o.el))
    );
    const marks = new Map(
      inside.flatMap((k, j) => (leaf[j] ? [[k.el, `\u0003${j}\u0003`]] : []))
    );
    return {
      look: {
        border: border(rcs),
        decl: el.getAttribute("style") || "",
        paint: [
          colour(rcs.backgroundColor),
          rcs.backgroundImage,
          rcs.boxShadow,
          `${rcs.outlineStyle} ${rcs.outlineWidth}`,
          radius(rcs),
          rcs.opacity,
        ].join(" | "),
      },
      texts: inside.map((k, j) => (leaf[j] ? copyOf([k.el], excluded) : null)),
      own: copyOf([el], excluded, [], marks),
    };
  };

  /** A key's text styling, and every element's inside it that moves or paints text. */
  const styleOf = (el) =>
    [el, ...el.querySelectorAll("*")]
      .map((e) => {
        const c = getComputedStyle(e);
        const text =
          e === el
            ? [
                c.wordSpacing,
                c.letterSpacing,
                c.textTransform,
                c.textAlign,
                c.textIndent,
                c.whiteSpace,
                c.fontVariantNumeric,
                c.fontFeatureSettings,
                c.fontKerning,
                c.direction,
              ]
            : [];
        return [
          ...text,
          c.display,
          c.position,
          c.top,
          c.right,
          c.bottom,
          c.left,
          c.transform,
          c.opacity,
          c.filter,
          c.textShadow,
          c.textDecorationLine,
          c.verticalAlign,
          c.paddingLeft,
          c.paddingRight,
          c.paddingTop,
          c.paddingBottom,
          c.marginLeft,
          c.marginRight,
        ].join("\u001f");
      })
      .join("\u001e");

  /** A key's glyphs' box: its text nodes' own boxes, never a child element's. */
  const glyphBox = (el, origin) => {
    const rects = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (!n.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects())
        if (r.width > 0 && r.height > 0) rects.push(r);
    }
    if (!rects.length) return null;
    const x = Math.min(...rects.map((r) => r.left));
    const y = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return [
      round(x + scrollX - origin.x),
      round(y + scrollY - origin.y),
      round(right - x),
      round(bottom - y),
    ];
  };

  /**
   * A row's `rows` deviations (PRV-35): for each, the shown elements its
   * selector matches in the row, in document order, each with its id
   * (idOf), its title link (the first link in its first heading: its href
   * as written, the post it names, or why it names none), how many headings
   * in it hold a link, whether a board repeats it (its parent is an
   * sc-for), its box (relative to the row), the keys inside it and its own
   * copy. `keyText` is each key's rendered text box. `listCounts` are the
   * row's count lines outside those elements: each shown element whose
   * visible text (never its label) reads as one and holds no element that
   * does, with its key, text, box and text box. `listCopy` is the row's
   * copy with each listed element and count line read as a marker (rows
   * \u0001<n>\u0001, count lines \u0002<n>\u0002), so the check can leave
   * out or replace each of them alone; `keyEls` each key's element id,
   * which motion is bound to.
   */
  const listsOf = (row, els, excluded, keys, origin) => {
    const lists = {};
    const marks = new Map();
    const boxOf = (el) => {
      const r = el.getBoundingClientRect();
      return [
        round(r.left + scrollX - origin.x),
        round(r.top + scrollY - origin.y),
        round(r.width),
        round(r.height),
      ];
    };
    const HEADINGS = "h1, h2, h3, h4, h5, h6";
    let next = 0;
    for (const q of row.lists) {
      lists[q.id] = frameMatches(els, excluded, q.selector)
        .filter(visible)
        .map((el) => {
          if (!marks.has(el)) marks.set(el, { n: next++, row: true });
          const head = el.querySelector(HEADINGS);
          const link = head && head.querySelector("a[href]");
          const heads = [
            ...(el.matches(HEADINGS) ? [el] : []),
            ...el.querySelectorAll(HEADINGS),
          ];
          const inside = keys.filter((k) => k.el === el || el.contains(k.el));
          const own = cappedRow(el, inside, excluded);
          return {
            look: own.look,
            texts: own.texts,
            own: own.own,
            el: idOf(el),
            mark: marks.get(el).n,
            href: link ? link.getAttribute("href") : null,
            ...(link ? postOf(link) : { post: null, why: null }),
            titles: heads.filter((h) => h.querySelector("a[href]")).length,
            repeated:
              !!el.parentElement && el.parentElement.localName === "sc-for",
            box: boxOf(el),
            keys: inside.map((k) => k.key),
            copy: copyOf([el], excluded),
          };
        });
    }
    const listedEls = [...marks.keys()];
    const counts = [];
    for (const root of els)
      for (const el of [root, ...root.querySelectorAll("*")]) {
        if (!/posts/.test(el.textContent || "")) continue;
        if (listedEls.some((x) => x === el || x.contains(el))) continue;
        if (excluded.some((x) => x === el || x.contains(el))) continue;
        if (!visible(el)) continue;
        const text = copyOf([el], excluded);
        if (!COUNT_LINE.test(text)) continue;
        // The innermost: none of its own elements reads as a count line.
        if (
          [...el.querySelectorAll("*")].some(
            (c) => visible(c) && COUNT_LINE.test(copyOf([c], excluded))
          )
        )
          continue;
        if (counts.some((c) => c.node === el)) continue;
        const hit = keys.find((k) => k.el === el);
        counts.push({
          node: el,
          key: hit ? hit.key : null,
          text,
          label: el.getAttribute("aria-label"),
        });
      }
    const listCounts = counts.map((c, i) => {
      marks.set(c.node, { n: i, row: false });
      return {
        mark: i,
        key: c.key,
        text: c.text,
        label: c.label,
        box: boxOf(c.node),
        textBox: textBox(c.node, origin),
      };
    });
    const markers = new Map(
      [...marks].map(([el, m]) => [
        el,
        m.row ? `\u0001${m.n}\u0001` : `\u0002${m.n}\u0002`,
      ])
    );
    return {
      lists,
      listCounts,
      keyStyle: Object.fromEntries(keys.map((k) => [k.key, styleOf(k.el)])),
      keyGlyph: Object.fromEntries(
        keys.flatMap((k) => {
          const t = glyphBox(k.el, origin);
          return t ? [[k.key, t]] : [];
        })
      ),
      keyText: Object.fromEntries(
        keys.flatMap((k) => {
          const t = textBox(k.el, origin);
          return t ? [[k.key, t]] : [];
        })
      ),
      listCopy: copyOf(els, excluded, [], markers),
      keyEls: Object.fromEntries(keys.map((k) => [k.key, idOf(k.el)])),
    };
  };

  /** The listed colour tokens an element defines (or inherits). */
  const tokensAt = (el, names) => {
    const cs = getComputedStyle(el);
    const out = {};
    for (const name of names) {
      const value = cs.getPropertyValue(name).trim();
      if (isColour(value)) out[name] = colour(value);
    }
    return out;
  };

  const tokenValues = (el, names) => {
    const cs = getComputedStyle(el);
    const out = {};
    for (const name of names) {
      const value = cs.getPropertyValue(name).trim();
      out[name] =
        value === "" ? "unset" : isColour(value) ? colour(value) : value;
    }
    return out;
  };

  /**
   * The photo a picture shows: its file name, read from the original source
   * when an image optimiser serves it (`/_next/image?url=/img/one.webp&w=…`).
   */
  const photoOf = (img) => {
    const src = img.currentSrc || img.getAttribute("src") || "";
    let url;
    try {
      url = new URL(src, location.href);
    } catch {
      return src.split("?")[0].split("/").pop();
    }
    const original = url.searchParams.get("url");
    if (original) {
      try {
        url = new URL(original, location.href);
      } catch {
        return original.split("?")[0].split("/").pop();
      }
    }
    return decodeURIComponent(url.pathname.split("/").pop());
  };

  const labelOf = (el) =>
    (el.getAttribute("aria-label") || el.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);

  /** What a control can change in a row: pictures, slides, scroll, pressed. */
  const showsOf = (els, excluded) => {
    const inRow = (selector, skipChildRows) => {
      const found = [];
      for (const root of els) {
        const list = root.matches(selector) ? [root] : [];
        list.push(...root.querySelectorAll(selector));
        for (const el of list) {
          if (found.includes(el) || !visible(el)) continue;
          if (skipChildRows && excluded.some((x) => x === el || x.contains(el)))
            continue;
          found.push(el);
        }
      }
      return found;
    };
    const scrolling = [];
    for (const root of els)
      for (const el of [root, ...root.querySelectorAll("*")]) {
        if (el.scrollWidth <= el.clientWidth + 1) continue;
        const o = getComputedStyle(el).overflowX;
        if (o === "auto" || o === "scroll") scrolling.push(el);
      }
    return {
      photos: inRow("img", true).map(photoOf),
      // A row's slides count even when they are rows of their own.
      slides: inRow('[aria-roledescription="slide"]', false).map(labelOf),
      scroll: scrolling.map((el) => Math.round(el.scrollLeft)),
      pressed: inRow(
        '[aria-pressed="true"], [aria-selected="true"], [aria-checked="true"], [aria-current]:not([aria-current="false"])',
        true
      ).map(labelOf),
    };
  };

  /** Scroll positions of the window and every scrolling element. */
  const scrollState = () => {
    const out = [scrollX, scrollY];
    for (const el of document.querySelectorAll("*"))
      if (
        el.scrollWidth > el.clientWidth + 1 ||
        el.scrollHeight > el.clientHeight + 1
      )
        out.push(el.scrollLeft, el.scrollTop);
    return out.join(",");
  };

  /**
   * Whether an element with `display: contents`, which has no box of its
   * own, shows its text: its nearest ancestor with a box shows, it is not
   * hidden, and a text node of its own renders.
   */
  const contentsShown = (el, cs) => {
    let box = el.parentElement;
    while (box && getComputedStyle(box).display === "contents")
      box = box.parentElement;
    if (!box || !visible(box) || cs.visibility !== "visible") return false;
    return [...el.childNodes].some((n) => {
      if (n.nodeType !== Node.TEXT_NODE || !n.textContent.trim()) return false;
      const range = document.createRange();
      range.selectNodeContents(n);
      return [...range.getClientRects()].some(
        (r) => r.width > 0 && r.height > 0
      );
    });
  };

  /** The probe faces and lines fontRuns added, until clearFontRuns. */
  const fontProbes = [];
  /** Input types that show no text of their own. */
  const NO_TEXT_INPUT = new Set([
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
  ]);

  window.__fidelity = {
    /**
     * Resolves once the page has drawn on for at least `ms` and at least
     * `frames` animation frames, if a finished animation still applies its
     * end value on the page (one that fills); with none, at once. Resolves
     * whether it waited.
     */
    drawOn(ms, frames) {
      if (!document.getAnimations().some((a) => a.playState === "finished"))
        return Promise.resolve(false);
      return new Promise((done) => {
        const until = performance.now() + ms;
        let drawn = 0;
        const frame = () =>
          ++drawn >= frames && performance.now() >= until
            ? done(true)
            : requestAnimationFrame(frame);
        requestAnimationFrame(frame);
      });
    },

    /** Starts a fresh motion record. */
    motionStart() {
      records.length = 0;
      recording = true;
    },

    /**
     * Resolves once every running animation has begun: none still waits to
     * start, and none sits at its first instant. A fade-in that has not begun
     * holds its element at opacity 0, so a page read then (a measure straight
     * after the take) reads it before its motion has started. On a quiet
     * host every animation has begun long before motion is taken, and this
     * resolves at once; on a starved one it waits for frames the page has not
     * drawn yet (PRV-39).
     */
    async motionBegun() {
      for (;;) {
        const waiting = document
          .getAnimations()
          .filter(
            (a) =>
              a.playState === "running" &&
              a.playbackRate !== 0 &&
              (a.pending || Number(a.currentTime) === 0)
          );
        if (!waiting.length) return;
        await Promise.all(waiting.map((a) => a.ready.catch(() => {})));
        await new Promise((r) => requestAnimationFrame(r));
      }
    },

    /**
     * Waits until a view transition the page has started is ready (or
     * skipped): until then its animations do not exist, and the page keeps
     * drawing frames, so no fixed wait covers it on a slow host.
     */
    async transitionReady() {
      const t = transition;
      if (t) await playing.get(t);
    },

    /**
     * Arms a hold at the fraction `at` for the view transition a step is
     * about to start: it is held the moment it is ready, whenever the
     * capture itself gets to hold().
     */
    holdArm(at) {
      armed = at;
    },

    /**
     * The motions recorded since motionStart, each attributed to the row and
     * key element it ran on. `owner` takes motions outside every row.
     */
    motionTake(spec) {
      sweep();
      // A transition's note counts once it played, or while it is still
      // live; one cancelled before it played (a reveal skipped once ready)
      // does not.
      const kept = records
        .splice(0)
        .filter(
          (rec) =>
            !rec.provisional ||
            ran.has(rec.anim) ||
            rec.anim.playState !== "idle"
        );
      fading = new Set(
        kept
          .filter((rec) => rec.fades && !rec.pseudo && !rec.settled)
          .map((rec) => rec.el)
      );
      try {
        const categories = Object.entries(spec.keys);
        const rows = spec.rows.map((row) => ({
          row,
          els: rowElements(row),
          excluded: excludedFor(row),
        }));
        const out = kept.map((rec) => {
          const target = rec.el;
          // The innermost row that holds the element wins (a child row).
          let best = null;
          for (const r of rows) {
            if (!r.els.some((e) => e === target || e.contains(target)))
              continue;
            if (r.excluded.some((x) => x === target || x.contains(target)))
              continue;
            best = r;
          }
          let key = "row";
          let keyEl = null;
          if (best) {
            const keys = keysOf(
              best.els,
              best.excluded,
              categories,
              best.row.named || []
            );
            // The key element itself, or else the innermost key holding it.
            const hit = keys.find((k) => k.el === target);
            const holders = keys.filter((k) => k.el.contains(target));
            const inner = holders.find(
              (h) => !holders.some((o) => o !== h && h.el.contains(o.el))
            );
            key = hit ? hit.key : inner ? inner.key : "row";
            keyEl = hit ? hit.el : inner ? inner.el : null;
          } else if (rec.pseudo) {
            key = "page";
          }
          // In a row with `frame` or `rows` deviations (PRV-34, PRV-35), the ids of the element's
          // ancestors: the check leaves its motion out only when the frame it
          // finally measures is one of them. And the id of its key element,
          // which the check binds the record to by element.
          const within =
            best &&
            ((best.row.frames && best.row.frames.length) ||
              (best.row.lists && best.row.lists.length))
              ? pathOf(target)
              : null;
          const now = asPlayed(rec);
          return {
            row: best ? best.row.id : spec.owner || null,
            key,
            name: rec.name,
            duration: now.duration,
            direction: now.direction,
            ...(within ? { in: within } : {}),
            ...(within && keyEl ? { at: idOf(keyEl) } : {}),
          };
        });
        out.sort((a, b) =>
          `${a.row}|${a.name}|${a.key}|${a.direction}|${a.duration}`.localeCompare(
            `${b.row}|${b.name}|${b.key}|${b.direction}|${b.duration}`
          )
        );
        return out;
      } finally {
        fading = null;
      }
    },

    /** Finite animations end; endless ones park at their start. */
    async settle() {
      for (const rec of records) rec.settled = true;
      for (const a of document.getAnimations()) {
        const t = a.effect ? a.effect.getComputedTiming() : null;
        try {
          if (t && Number.isFinite(t.endTime)) a.finish();
          else {
            a.pause();
            a.currentTime = 0;
          }
        } catch {
          // An animation that cannot be finished is left as it is.
        }
      }
      // A smooth scroll (a chip strip) is not an animation: wait for it.
      let last = scrollState();
      for (let same = 0, i = 0; same < 3 && i < 120; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = scrollState();
        same = now === last ? same + 1 : 0;
        last = now;
      }
      // Every picture decoded, so a shot never catches one half painted.
      await Promise.all(
        [...document.images].map((i) => i.decode().catch(() => {}))
      );
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r))
      );
      await document.fonts.ready;
    },

    /**
     * Notes every animation still running, so one a later settle() finishes
     * early is in the record all the same.
     */
    motionSweep() {
      sweep();
    },

    /**
     * Holds every running animation, a view transition's included, at the
     * same fraction `at` of its active duration, so an in-flight state is one
     * fixed frame whenever the capture reaches it. Returns the viewport when
     * a view transition is held: the only frame it draws.
     */
    async hold(at) {
      armed = null;
      const held = transition;
      if (held) await playing.get(held);
      // Only what is moving now: a finished load animation stays finished.
      // A transition armed for this hold is held already.
      for (const a of document.getAnimations())
        if (a.playState === "running" && finite(a)) holdAt(a, at);
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r))
      );
      return held && transition === held
        ? [scrollX, scrollY, innerWidth, innerHeight]
        : null;
    },

    /**
     * Hides board elements a later ticket adds (a partial build): those on
     * the page now, and any a later step mounts (a plate's interior appears
     * only once its tab is picked), through a stylesheet that stays.
     */
    hide(entries) {
      const rule = (entry) =>
        entry.mode === "remove"
          ? ["display", "none"]
          : ["visibility", "hidden"];
      const style = document.createElement("style");
      style.dataset.fidelityHide = "";
      style.textContent = entries
        .map((entry) => {
          const [prop, value] = rule(entry);
          return `:is(${entry.selector}) { ${prop}: ${value} !important; }`;
        })
        .join("\n");
      (document.head || document.documentElement).appendChild(style);
      for (const entry of entries) {
        const [prop, value] = rule(entry);
        for (const el of document.querySelectorAll(entry.selector))
          el.style.setProperty(prop, value, "important");
      }
    },

    /**
     * Leaves board rows out for "rows-omitted" entries (PRV-43; Hide in
     * scripts/boards/plan.ts), once a state is reached and before reduce.
     * Each entry names its section's board element (`root`, one element),
     * a row selector (a list and its rows, joined by `>`), the other
     * sections the board draws here, the other elements the harness tracks
     * (`tracked`, each within its row's element), the paths a row may
     * credit, and `marks`: each path of the board's data with its marker.
     * The selector's matches within the section are the rows. Each must be
     * one of its list's repeated project rows: its whole chain inside the
     * section; neither inside another section nor holding one, nor holding
     * a tracked element; and every element its list holds a match too (so
     * no wrapper, and no part of a row, is one). Each row's links, read as
     * rowPath in plan.ts reads them, name exactly one entry of the data,
     * every one of them that entry or a credit, and no two rows name the
     * same entry. Each row whose entry holds the marker true is left out
     * with its space. Anything else throws, naming the deviation. Returns,
     * per entry, what it was (the section's root and the signed line's hash
     * with it), the path of each list from the root, and the paths of the
     * rows it left out.
     */
    omitRows(spec) {
      const pathOf = (href) => {
        const raw = (href || "").trim();
        if (!raw || raw.startsWith("#")) return null;
        try {
          const url = new URL(raw, "http://board.invalid/");
          if (url.origin !== "http://board.invalid") return null;
          return url.pathname.replace(/\/+$/, "") || "/";
        } catch {
          return null;
        }
      };
      return spec.entries.map((entry) => {
        const stop = (why) => {
          throw new Error(`rows-omitted ${entry.id}: ${why}`);
        };
        const marks = entry.marks;
        if (!marks) stop("no data from the board's markup");
        const roots = [...document.querySelectorAll(entry.root)];
        if (roots.length !== 1)
          stop(
            `${entry.root} (${entry.section}) matches ${roots.length} elements, not one`
          );
        const root = roots[0];
        const rows = [...root.querySelectorAll(entry.selector)];
        if (!rows.length)
          stop(`${entry.selector} matches no row in ${entry.section}`);
        const depth = entry.selector.split(">").length - 1;
        const inner = (entry.others || []).flatMap((o) =>
          [...root.querySelectorAll(o.board)].map((el) => [
            `${o.id}, another section`,
            el,
          ])
        );
        const held = [
          ...inner,
          ...(entry.tracked || []).flatMap((t) =>
            [...document.querySelectorAll(t.within)]
              .flatMap((w) => [...w.querySelectorAll(t.selector)])
              .filter((el) => root.contains(el))
              .map((el) => [t.what, el])
          ),
        ];
        const credits = new Set(entry.credits || []);
        const matched = new Set(rows);
        for (const row of rows) {
          let top = row;
          for (let i = 0; i < depth && top; i++) top = top.parentElement;
          if (!top || !root.contains(top))
            stop(
              `${entry.selector} matches a row whose list is not inside ${entry.section}`
            );
          const other = inner.find(([, el]) => el.contains(row));
          if (other) stop(`${entry.selector} matches a row inside ${other[0]}`);
          const holds = held.find(([, el]) => row.contains(el));
          if (holds)
            stop(`${entry.selector} matches a row that holds ${holds[0]}`);
          for (const sibling of row.parentElement.children)
            if (!matched.has(sibling))
              stop(
                `${entry.selector} matches a row whose list also holds a ${sibling.tagName.toLowerCase()} that is not one of its rows`
              );
        }
        const byPath = new Map();
        const bound = rows.map((row) => {
          const links = [
            ...(row.matches("a[href]") ? [row] : []),
            ...row.querySelectorAll("a[href]"),
          ];
          const named = [
            ...new Set(
              links
                .map((a) => pathOf(a.getAttribute("href")))
                .filter((p) => p !== null && Object.hasOwn(marks, p))
            ),
          ];
          if (named.length !== 1)
            stop(
              `${entry.selector} matches a row whose links name ${
                named.length ? named.join(", ") : "no entry"
              } of the board's data, not one entry`
            );
          const loose = links.find((a) => {
            const p = pathOf(a.getAttribute("href"));
            return p !== named[0] && !credits.has(p);
          });
          if (loose)
            stop(
              `${entry.selector} matches a row with a link to ${loose.getAttribute(
                "href"
              )}, which names neither its entry ${named[0]} nor a credit`
            );
          if (byPath.has(named[0]))
            stop(`${entry.selector} matches two rows that name ${named[0]}`);
          byPath.set(named[0], row);
          return [row, named[0]];
        });
        const left = [];
        for (const [row, p] of bound)
          if (marks[p] === true) {
            row.setAttribute("data-fidelity-omit", "");
            row.style.setProperty("display", "none", "important");
            left.push(p);
          }
        const pathFrom = (el) => {
          const steps = [];
          for (let at = el; at && at !== root; at = at.parentElement)
            steps.unshift(
              `${at.tagName.toLowerCase()}:nth-child(${
                [...at.parentElement.children].indexOf(at) + 1
              })`
            );
          return steps.join(" > ") || ":scope";
        };
        return {
          id: entry.id,
          section: entry.section,
          root: entry.root,
          selector: entry.selector,
          marker: entry.marker,
          register: entry.register,
          lists: [
            ...new Set(rows.map((r) => pathFrom(r.parentElement))),
          ].sort(),
          rows: left.sort(),
        };
      });
    },

    /**
     * Changes a reached board state before it is measured (Hide in
     * scripts/boards/plan.ts). Each "unwrap" element is replaced by its own
     * child nodes, so its text stays where it was, as plain text. Each
     * "omit" entry leaves out, within the elements its selector matches, the
     * element that bears the entry's text: the innermost whose rendered text
     * is the entry's text (with whitespace collapsed), unless it also holds a
     * control, frame or picture. The entries are applied together until none
     * finds more, so a marker inside a line counts as gone when the line is
     * judged. The element's container is left out with it only while the
     * container is not itself a control, frame or picture and holds nothing
     * else: no other rendered text and no control, frame or picture. That
     * climb stops at the row's own element (which goes too only when the row
     * keeps another). Text that shares its element with other text is left
     * as it is. Returns how many elements each entry left out.
     */
    reduce(spec) {
      for (const entry of spec.entries)
        if (entry.mode === "unwrap")
          for (const el of [...document.querySelectorAll(entry.selector)])
            el.replaceWith(...el.childNodes);
      const omits = spec.entries.filter((e) => e.mode === "omit");
      const norm = (s) => s.replace(/\s+/g, " ").trim();
      const leftOut = new Set();
      const leave = (el) => {
        leftOut.add(el);
        el.setAttribute("data-fidelity-omit", "");
        el.style.setProperty("display", "none", "important");
      };
      const rendered = (t) => {
        const range = document.createRange();
        range.selectNodeContents(t);
        return [...range.getClientRects()].some(
          (r) => r.width > 0 && r.height > 0
        );
      };
      /** An element's rendered text, as one line. */
      const textOf = (el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let s = "";
        let n;
        while ((n = walker.nextNode()))
          if (n.data.trim() && rendered(n)) s += n.data;
        return norm(s);
      };
      const content = [spec.keys.control, spec.keys.frame, spec.keys.image]
        .filter(Boolean)
        .join(", ");
      /** A control, frame or picture still shown in (or as) `el`. */
      const holdsContent = (el) =>
        (el.matches(content) && visible(el)) ||
        [...el.querySelectorAll(content)].some((c) => visible(c));
      const counts = omits.map(() => 0);
      const rootsOf = omits.map((e) => [
        ...document.querySelectorAll(e.selector),
      ]);
      for (let changed = true; changed; ) {
        changed = false;
        omits.forEach((entry, i) => {
          const want = norm(entry.text);
          const roots = rootsOf[i];
          const found = roots
            .flatMap((r) => [r, ...r.querySelectorAll("*")])
            .filter((el) => !leftOut.has(el) && textOf(el) === want);
          // The element bearing the text; one that also holds a control,
          // frame or picture keeps it (only its text is the row's to drop).
          const bearers = found.filter(
            (el) =>
              !found.some((o) => o !== el && el.contains(o)) &&
              !holdsContent(el)
          );
          for (let el of bearers) {
            // Not a row's last shown element: the row would be gone.
            if (
              roots.includes(el) &&
              !roots.some((r) => r !== el && !leftOut.has(r) && visible(r))
            )
              continue;
            // The container the element leaves empty goes with it.
            for (;;) {
              const up = el.parentElement;
              if (!up || !roots.some((r) => r.contains(up))) break;
              if (up.matches(content)) break;
              if (textOf(up) !== want && textOf(up) !== "") break;
              if (
                roots.includes(up) &&
                !roots.some((r) => r !== up && !leftOut.has(r) && visible(r))
              )
                break;
              const rest = [...up.children].filter(
                (c) => c !== el && !leftOut.has(c)
              );
              if (rest.some((c) => textOf(c) !== "" || holdsContent(c))) break;
              el = up;
            }
            leave(el);
            counts[i]++;
            changed = true;
          }
        });
      }
      return counts;
    },

    /**
     * Draws the signed copy rows' built text (PRV-46). Each entry names, within
     * the elements its selector matches, the innermost element whose
     * rendered text is the entry's text (whitespace collapsed); it must be
     * exactly one, its text one text node, and no row may have drawn it
     * already. That text node alone becomes the entry's `to`, so every
     * element inside it stays, and the element is marked with the row's id
     * (`data-fidelity-render`), which measure() reports by its own key. Throws,
     * naming the entry, otherwise.
     */
    render(spec) {
      const norm = (s) => s.replace(/\s+/g, " ").trim();
      /** The element's non-blank text nodes that render, in order. */
      const shown = (el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const out = [];
        let n;
        while ((n = walker.nextNode())) {
          const range = document.createRange();
          range.selectNodeContents(n);
          if (
            n.data.trim() &&
            [...range.getClientRects()].some((r) => r.width > 0 && r.height > 0)
          )
            out.push(n);
        }
        return out;
      };
      const textOf = (el) =>
        norm(
          shown(el)
            .map((n) => n.data)
            .join("")
        );
      for (const entry of spec.entries) {
        const want = norm(entry.text);
        const roots = [...document.querySelectorAll(entry.selector)];
        const found = roots
          .flatMap((r) => [r, ...r.querySelectorAll("*")])
          .filter((el) => textOf(el) === want);
        const bearers = found.filter(
          (el) => !found.some((o) => o !== el && el.contains(o))
        );
        if (bearers.length !== 1)
          throw new Error(
            `${entry.id}: ${bearers.length} elements within ${entry.selector} have the whole text "${entry.text}", not one`
          );
        const el = bearers[0];
        // A row is drawn once: an element another row drew is not drawn again.
        const by = el.closest("[data-fidelity-render]");
        if (by)
          throw new Error(
            `${entry.id}: "${entry.text}" is in an element ${by.getAttribute("data-fidelity-render")} already drew`
          );
        // Only the text changes: the element keeps every element inside it
        // (a picture, a control), so nothing unsigned is left out.
        const nodes = shown(el);
        if (nodes.length !== 1)
          throw new Error(
            `${entry.id}: "${entry.text}" is ${nodes.length} text nodes within ${entry.selector}, not one`
          );
        const n = nodes[0];
        n.data = `${/^\s*/.exec(n.data)[0]}${entry.to}${/\s*$/.exec(n.data)[0]}`;
        el.setAttribute("data-fidelity-render", entry.id);
      }
    },

    /** Measures rows; see scripts/boards/capture.ts for the shape. */
    measure(spec) {
      const categories = Object.entries(spec.keys);
      const out = { rows: {}, tokens: {} };
      const all = [];
      for (const row of spec.rows) {
        const els = rowElements(row);
        if (!els.length) {
          out.rows[row.id] = null;
          continue;
        }
        const excluded = excludedFor(row);
        const rects = els.map((e) => e.getBoundingClientRect());
        const x = Math.min(...rects.map((r) => r.left)) + scrollX;
        const y = Math.min(...rects.map((r) => r.top)) + scrollY;
        const right = Math.max(...rects.map((r) => r.right)) + scrollX;
        const bottom = Math.max(...rects.map((r) => r.bottom)) + scrollY;
        const origin = { x, y };
        const keys = keysOf(els, excluded, categories, row.named || []);
        out.rows[row.id] = {
          box: [round(x), round(y), round(right - x), round(bottom - y)],
          copy: copyOf(els, excluded),
          keys: keys.map((k) => keyData(k, origin)),
          order: 0,
          shows: showsOf(els, excluded),
        };
        // The elements signed copy rows drew (PRV-46), each by its key when
        // the drawn element is a key itself, or null: an ancestor's key
        // would not move with the drawn text. The board runtime's bare
        // interpolation wrapper (an unstyled inline span.sc-interp holding
        // its parent's whole text) is no box of its own: its parent is
        // the drawn element.
        const drawn = {};
        const flat = (e) => e.textContent.replace(/\s+/g, " ").trim();
        const interp = (e) =>
          e.tagName === "SPAN" &&
          e.classList.length === 1 &&
          e.classList.contains("sc-interp") &&
          !e.hasAttribute("style") &&
          getComputedStyle(e).display === "inline" &&
          !!e.parentElement &&
          flat(e.parentElement) === flat(e);
        for (const el of document.querySelectorAll("[data-fidelity-render]")) {
          if (!els.some((r) => r === el || r.contains(el))) continue;
          if (excluded.some((x) => x === el || x.contains(el))) continue;
          const bound = interp(el) ? el.parentElement : el;
          const own = keys.find((k) => k.el === bound);
          drawn[el.getAttribute("data-fidelity-render")] = own ? own.key : null;
        }
        if (Object.keys(drawn).length) out.rows[row.id].drawn = drawn;
        if (row.frames && row.frames.length)
          Object.assign(
            out.rows[row.id],
            framesOf(row, els, excluded, keys, origin)
          );
        if (row.lists && row.lists.length)
          Object.assign(
            out.rows[row.id],
            listsOf(row, els, excluded, keys, origin)
          );
        all.push({ id: row.id, x, y });
      }
      // Rendered order: top to bottom, and left to right on one line (tops
      // within 4px), so a CSS reorder counts and DOM order does not.
      all.sort((a, b) => (Math.abs(a.y - b.y) > 4 ? a.y - b.y : a.x - b.x));
      all.forEach((r, i) => {
        out.rows[r.id].order = i;
      });
      // Tokens are read where the palette is defined: the board's wrapper,
      // or the site's scope for the same tokens.
      const scope = spec.tokens && document.querySelector(spec.tokens.scope);
      out.tokens = !scope
        ? {}
        : spec.tokens.read
          ? tokenValues(scope, spec.tokens.read)
          : tokensAt(scope, spec.tokens.names);
      return out;
    },

    /**
     * The files the page shows as pictures: each image's chosen source (its
     * `<picture>` source for this width) and each CSS background image, as
     * URLs. What the page renders, not what the browser happened to fetch.
     */
    photos() {
      const out = new Set();
      for (const img of document.images) {
        const src = img.currentSrc || img.src;
        if (src) out.add(src);
      }
      for (const el of document.querySelectorAll("*"))
        for (const m of getComputedStyle(el).backgroundImage.matchAll(
          /url\("?([^")]+)"?\)/g
        ))
          out.add(m[1]);
      return [...out].sort();
    },

    /**
     * The page's font faces: each @font-face rule with its family, weight,
     * style, range and file, and the load status of the face it made; and
     * the first family and weight of every visible text element in `rows`.
     */
    fonts(spec) {
      const faces = [];
      const ranges = (v) =>
        (v || "U+0-10FFFF")
          .split(",")
          .map((r) => r.trim().replace(/^U\+/i, "").split("-"))
          .map(([a, b]) => `${parseInt(a, 16)}-${parseInt(b || a, 16)}`)
          .join(",");
      const loaded = [...document.fonts];
      // document.fonts lists the CSS faces in rule order: each rule takes the
      // next face with its descriptors, so two rules alike keep their own.
      const taken = new Set();
      for (const sheet of document.styleSheets) {
        let rules;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        for (const rule of rules) {
          if (!(rule instanceof CSSFontFaceRule)) continue;
          const st = rule.style;
          const fam = st
            .getPropertyValue("font-family")
            .trim()
            .replace(/^["']|["']$/g, "");
          const weight = st.getPropertyValue("font-weight").trim() || "400";
          const style = st.getPropertyValue("font-style").trim() || "normal";
          const range = ranges(st.getPropertyValue("unicode-range"));
          const urls = [
            ...st
              .getPropertyValue("src")
              .matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g),
          ].map((m) => new URL(m[1], sheet.href || location.href).href);
          const face = loaded.find(
            (f) =>
              !taken.has(f) &&
              f.family.replace(/^["']|["']$/g, "") === fam &&
              f.weight === weight &&
              f.style === style &&
              ranges(f.unicodeRange) === range
          );
          if (face) taken.add(face);
          faces.push({
            family: fam,
            weight,
            style,
            urls,
            local: /local\(/.test(st.getPropertyValue("src")),
            status: face ? face.status : "unknown",
          });
        }
      }
      const used = new Set();
      for (const row of spec.rows)
        for (const root of rowElements(row))
          for (const el of [root, ...root.querySelectorAll(spec.text)]) {
            if (!visible(el) || !el.textContent.trim()) continue;
            const cs = getComputedStyle(el);
            const first = cs.fontFamily
              .split(",")[0]
              .trim()
              .replace(/^["']|["']$/g, "");
            used.add(`${first}|${cs.fontWeight}|${cs.fontStyle}`);
          }
      return { faces, used: [...used].sort() };
    },

    /**
     * The text runs of `spec.rows`, for a font row's check: every visible
     * element (one with `display: contents` too) that paints text of its
     * own (a non-blank text node, or a control's value or, when it has none,
     * its placeholder), tagged `spec.attr` with its id, with the innermost key element that holds it
     * (keys named as measure names them), its font-family list, weight and
     * style. Each of `spec.probes` (id to URL) paints a line in a face loaded
     * from that URL alone, tagged `probe:<id>`, so the caller can name the
     * font that file paints. A probe face loads within `spec.deadline` ms or
     * is left out; `probes` says how each load went, and the lines are laid
     * out before this returns.
     */
    async fontRuns(spec) {
      const categories = Object.entries(spec.keys);
      const families = (value) =>
        value
          .split(",")
          .map((f) => f.trim().replace(/^["']|["']$/g, ""))
          .filter(Boolean);
      const runs = [];
      for (const row of spec.rows) {
        const els = rowElements(row);
        const excluded = excludedFor(row);
        const keyOf = new Map(
          keysOf(els, excluded, categories, row.named || []).map((k) => [
            k.el,
            k.key,
          ])
        );
        const keyFor = (el) => {
          for (let n = el; n; n = n.parentElement) {
            if (keyOf.has(n)) return keyOf.get(n);
            if (els.includes(n)) break;
          }
          return null;
        };
        const tag = (el, cs, text) => {
          const id = `run:${runs.length}`;
          el.setAttribute(spec.attr, id);
          runs.push({
            id,
            row: row.id,
            key: keyFor(el),
            families: families(cs.fontFamily),
            weight: cs.fontWeight,
            style: cs.fontStyle,
            text: text.trim().replace(/\s+/g, " ").slice(0, 40).trim(),
          });
        };
        for (const root of els)
          for (const el of [root, ...root.querySelectorAll("*")]) {
            if (el.hasAttribute(spec.attr)) continue;
            if (excluded.some((x) => x === el || x.contains(el))) continue;
            const cs = getComputedStyle(el);
            if (
              !(cs.display === "contents" ? contentsShown(el, cs) : visible(el))
            )
              continue;
            if (
              el instanceof HTMLTextAreaElement ||
              (el instanceof HTMLInputElement && !NO_TEXT_INPUT.has(el.type))
            ) {
              if (el.value.trim()) tag(el, cs, el.value);
              else if (el.placeholder.trim())
                tag(el, getComputedStyle(el, "::placeholder"), el.placeholder);
              continue;
            }
            if (el instanceof HTMLInputElement) continue;
            if (el instanceof HTMLSelectElement) {
              const option = el.selectedOptions[0];
              if (option && option.text.trim()) tag(el, cs, option.text);
              continue;
            }
            const own = [...el.childNodes]
              .filter((n) => n.nodeType === Node.TEXT_NODE)
              .map((n) => n.textContent)
              .join("");
            if (own.trim()) tag(el, cs, own);
          }
      }
      const loads = {};
      for (const [id, url] of Object.entries(spec.probes || {})) {
        const family = `__fidelity_probe_${fontProbes.length}`;
        const face = new FontFace(family, `url("${url}")`);
        let timer;
        try {
          await Promise.race([
            face.load(),
            new Promise((_, no) => {
              timer = setTimeout(
                () => no(new Error(`not loaded in ${spec.deadline} ms`)),
                spec.deadline
              );
            }),
          ]);
          loads[id] = "loaded";
        } catch (e) {
          loads[id] = String(e && e.message ? e.message : e);
          continue;
        } finally {
          clearTimeout(timer);
        }
        document.fonts.add(face);
        const el = document.createElement("span");
        el.textContent = "Probe";
        el.style.cssText = `position: fixed; left: 0; top: 0; white-space: nowrap; pointer-events: none; font-family: "${family}";`;
        el.setAttribute(spec.attr, `probe:${id}`);
        document.body.append(el);
        fontProbes.push({ face, el });
      }
      // Laid out now: a line Chromium has not laid out reports no font.
      for (const { el } of fontProbes) el.getBoundingClientRect();
      return { runs, probes: loads };
    },

    /** Removes fontRuns' tags, probe lines and probe faces. */
    clearFontRuns(attr) {
      for (const el of document.querySelectorAll(`[${attr}]`))
        el.removeAttribute(attr);
      for (const { face, el } of fontProbes.splice(0)) {
        el.remove();
        document.fonts.delete(face);
      }
    },
  };
})();
