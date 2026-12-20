import { buildReviewDiff } from "../src/reviewDiff";

function check(condition: boolean, message: string) {
	if (!condition) throw new Error(message);
}

const compare = (baseline: string, shown: string) =>
	buildReviewDiff({ baseline, shown, token: "snapshot", baselineHeadings: [], shownHeadings: [] });

const paragraph = "作者核对了样本来源与访谈记录，并逐条复查了研究结论。";
const text = Array.from({ length: 800 }, (_, i) => paragraph + i).join("\n");
const baseline = "# 导论\n" + text + "\n## 方法\n样本 120 人\n## 讨论\n引用原句\n结尾\n";
const s1 = baseline.replace("样本 120", "样本 150");
const s2 = s1.replace("引用原句\n", "");
const s3 = s2 + "新结论\n";
const s4 = s3 + "临时句\n";
const shown = s4.replace("临时句\n", "");
const headings = [
	{ line: 1, title: "导论" },
	{ line: 802, title: "方法" },
	{ line: 804, title: "讨论" },
];
const start = Date.now();
const changes = buildReviewDiff({
	baseline,
	shown,
	token: "snapshot",
	baselineHeadings: headings,
	shownHeadings: headings,
});
check(baseline.length >= 20000 && changes.length === 3, "net changes across five saves");
const [edit, deletion, addition] = changes;
check(
	edit.kind === "replace" && edit.before.start === 803 && edit.before.heading === "方法",
	"method attribution",
);
check(
	deletion.kind === "delete" &&
		deletion.before.text === "引用原句\n" &&
		deletion.before.heading === "讨论" &&
		deletion.after.count === 0,
	"deleted citation",
);
check(
	addition.kind === "insert" &&
		addition.after.start === 806 &&
		addition.after.text === "新结论\n" &&
		addition.before.count === 0,
	"new conclusion",
);
check(
	edit.parts.some((p) => p.kind === "delete" && p.text === "120") &&
		edit.parts.some((p) => p.kind === "insert" && p.text === "150"),
	"numeric edits",
);
console.log("PASS", baseline.length, "characters, five saves, three changes,", Date.now() - start, "ms");

check(compare("a\rb\r\n", "a\nb\n").length === 0, "line endings");
check(compare("a\n", "a").length === 1, "final newline");
check(compare("A\nB\nC\nD", "X\nY\nC\nZ").length === 2, "group adjacent changes");
check(compare("A\n\nB", "X\n\nY").length === 2, "blank line separates groups");
check(compare("a\n", "")[0]?.kind === "delete", "empty document");
check(compare("", "a\n")[0]?.kind === "insert", "first insertion");

for (const [a, b] of [
	["---\ntitle: A\n---", "---\ntitle: B\n---"],
	["**加粗**", "__加粗__"],
	["[来源](a.md)", "[来源](b.md)"],
	["|甲|120|", "|甲|150|"],
	["$x^2$", "$x^3$"],
	["```mermaid\nA-->B\n```", "```mermaid\nA-->C\n```"],
	["<script>bad()</script>", ""],
	[" 👩‍💻 ", "👩‍💻"],
	["a\na\nb\na", "a\nb\nb\na"],
]) {
	const groups = compare(a, b);
	check(groups.length > 0, "missed " + a);
	for (const g of groups) {
		check(
			g.parts
				.filter((p) => p.kind !== "insert")
				.map((p) => p.text)
				.join("") === g.before.text,
			"old source lost",
		);
		check(
			g.parts
				.filter((p) => p.kind !== "delete")
				.map((p) => p.text)
				.join("") === g.after.text,
			"new source lost",
		);
	}
}
console.log("PASS source-only edits, structure, whitespace and empty files");
const appended = compare("保留", "保留\n新增");
check(
	appended.length === 1 && appended[0].kind === "insert" && appended[0].after.text === "新增",
	"appending to unterminated line",
);
check(compare("保留\n删除", "保留")[0].kind === "delete", "remove final line");
check(compare("旧行\n".repeat(5000), "")[0].before.count === 5000, "large full deletion");

const repeated = compare("甲\n甲\n乙", "甲\n乙\n乙");
check(
	repeated.length === 1 &&
		repeated[0].kind === "replace" &&
		repeated[0].before.start === 2 &&
		repeated[0].after.start === 2,
	"repeated lines shifted",
);
const rewrite = compare("甲乙丙丁\n".repeat(5000), "戊己庚辛\n".repeat(5000));
check(
	rewrite.length === 1 && rewrite[0].before.count === 5000 && rewrite[0].after.count === 5000,
	"complete rewrite",
);
console.log("PASS repeated lines and 5,000-line deletion and rewrite");

const repeatedSection = compare("# A\n待确认\n通过\n# B\n内容\n", "# A\n通过\n通过\n# B\n内容\n");
check(
	repeatedSection.length === 1 &&
		repeatedSection[0].kind === "replace" &&
		repeatedSection[0].before.start === 2 &&
		repeatedSection[0].after.start === 2,
	"duplicate status across sections",
);
check(compare("A\nB", "X\nB\n").length === 1, "adjacent final newline");
check(compare("A\nB\nC", "X\nB\nC\n").length === 2, "separate final newline");

const sections = compare("# A\n待确认\n通过\n# B\n旧\n", "# A\n通过\n通过\n# B\n新\n");
check(
	sections.length === 2 &&
		sections.every((c) => c.kind === "replace") &&
		sections[0].before.start === 2 &&
		sections[1].after.start === 5,
	"repeated status with two edited sections",
);
const longSections = (line: string) => line.repeat(2500) + "\n" + line.repeat(2500);
const rewrites = compare(longSections("甲乙丙丁\n"), longSections("戊己庚辛\n"));
check(rewrites.length === 2 && rewrites[1].before.start === 2502, "blank line in long rewrite");
const moved = compare("a\nb\nc\nd\ne", "x\na\nb\nc\nd");
check(moved.length === 2 && moved[0].kind === "insert" && moved[1].kind === "delete", "shifted lines");
console.log("PASS repeated lines across sections, separated rewrites and shifted blocks");

const extended = compare("# A\n待确认\n通过\n# B\n旧\n", "# A\n通过\n通过\n# B\n新\n增加\n");
check(
	extended.length === 2 && extended[0].kind === "replace" && extended[1].after.count === 2,
	"repeated status with added lines in another section",
);
