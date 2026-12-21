import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  cleanProjectPath,
  parseGitDir,
  parseRemoteUrl,
  parseRemotes,
  pickRemote,
  resolveGitProject,
} from "./git-remote.ts";

test("parseRemoteUrl handles https, scp, ssh and subgroups", () => {
  assert.deepEqual(
    parseRemoteUrl("https://gitlab.com/otagamo/openchamber-gitlab-mr.git"),
    {
      host: "gitlab.com",
      path: "otagamo/openchamber-gitlab-mr",
    },
  );
  assert.deepEqual(
    parseRemoteUrl("git@gitlab.wefor.com.br:desenvolvimento/workplanner.git"),
    {
      host: "gitlab.wefor.com.br",
      path: "desenvolvimento/workplanner",
    },
  );
  assert.deepEqual(
    parseRemoteUrl("ssh://git@GitLab.Example.com:2222/group/sub/proj.git"),
    {
      host: "gitlab.example.com",
      path: "group/sub/proj",
    },
  );
  assert.deepEqual(
    parseRemoteUrl("https://user:token@gitlab.example.com/group/proj/"),
    {
      host: "gitlab.example.com",
      path: "group/proj",
    },
  );
  assert.equal(parseRemoteUrl(""), null);
  assert.equal(parseRemoteUrl("not a url"), null);
  assert.equal(parseRemoteUrl("https://gitlab.com/"), null);
  assert.equal(cleanProjectPath("/group/proj.git/"), "group/proj");
});

test("parseRemotes and pickRemote prefer origin, then upstream, then first", () => {
  const config = `[core]\n\trepositoryformatversion = 0\n[remote "fork"]\n\turl = https://gitlab.com/fork/proj.git\n[remote "upstream"]\n\turl = git@gitlab.com:up/up.git\n[remote "origin"]\n\turl = https://gitlab.com/me/proj.git\n`;
  assert.equal(parseRemotes(config).length, 3);
  const picked = pickRemote(config);
  assert.equal(picked?.name, "origin");
  assert.deepEqual(picked?.remote, { host: "gitlab.com", path: "me/proj" });

  const withoutOrigin = config.replace(
    '[remote "origin"]\n\turl = https://gitlab.com/me/proj.git\n',
    "",
  );
  assert.equal(pickRemote(withoutOrigin)?.name, "upstream");

  const onlyFork = `[remote "fork"]\n\turl = https://gitlab.com/fork/proj.git\n`;
  assert.equal(pickRemote(onlyFork)?.name, "fork");
  assert.equal(pickRemote("[core]\n\tbare = false\n"), null);
});

test("pickRemote skips a remote whose URL does not parse", () => {
  const config = `[remote "origin"]\n\turl = not valid\n[remote "upstream"]\n\turl = https://gitlab.com/up/proj.git\n`;
  assert.equal(pickRemote(config)?.name, "upstream");
});

test("pickRemote prefers a remote whose host matches the configured GitLab", () => {
  const config = `[remote "gitlab"]\n\turl = https://gitlab.wefor.com.br/desenvolvimento/workplanner-collection.git\n[remote "origin"]\n\turl = https://github.com/weformainbr/workplanner-collection.git\n`;
  assert.equal(pickRemote(config)?.name, "origin");
  const matched = pickRemote(config, "gitlab.wefor.com.br");
  assert.equal(matched?.name, "gitlab");
  assert.deepEqual(matched?.remote, {
    host: "gitlab.wefor.com.br",
    path: "desenvolvimento/workplanner-collection",
  });
  assert.equal(pickRemote(config, "gitlab.com")?.name, "origin");
});

test("parseGitDir reads a linked worktree pointer", () => {
  assert.equal(
    parseGitDir("gitdir: /repo/.git/worktrees/feature\n"),
    "/repo/.git/worktrees/feature",
  );
  assert.equal(
    parseGitDir("\uFEFFgitdir: C:/repo/.git/worktrees/feature\r\n"),
    "C:/repo/.git/worktrees/feature",
  );
  assert.equal(parseGitDir("not a worktree"), null);
});

test("resolveGitProject reads a regular repository remote", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gitlab-mr-remote-"));
  try {
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(
      join(dir, ".git", "config"),
      '[remote "origin"]\n\turl = https://gitlab.wefor.com.br/desenvolvimento/app.git\n',
    );
    const resolved = await resolveGitProject(dir);
    assert.deepEqual(resolved, {
      ok: true,
      host: "gitlab.wefor.com.br",
      project: "desenvolvimento/app",
      remote: "origin",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resolveGitProject follows a linked worktree .git file to the main config", async () => {
  const root = await mkdtemp(join(tmpdir(), "gitlab-mr-worktree-"));
  try {
    const main = join(root, "main");
    const worktree = join(root, "feature");
    await mkdir(join(main, ".git", "worktrees", "feature"), {
      recursive: true,
    });
    await mkdir(worktree, { recursive: true });
    await writeFile(
      join(main, ".git", "config"),
      '[remote "origin"]\n\turl = git@gitlab.com:team/app.git\n',
    );
    await writeFile(
      join(worktree, ".git"),
      `gitdir: ${join(main, ".git", "worktrees", "feature")}\n`,
    );
    const resolved = await resolveGitProject(worktree);
    assert.deepEqual(resolved, {
      ok: true,
      host: "gitlab.com",
      project: "team/app",
      remote: "origin",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveGitProject reports missing directory, non-repository and missing remote", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gitlab-mr-empty-"));
  try {
    assert.deepEqual(await resolveGitProject(null), {
      ok: false,
      reason: "no-project",
    });
    assert.deepEqual(await resolveGitProject(dir), {
      ok: false,
      reason: "not-a-repo",
    });
    await mkdir(join(dir, ".git"), { recursive: true });
    await writeFile(join(dir, ".git", "config"), "[core]\n\tbare = false\n");
    assert.deepEqual(await resolveGitProject(dir), {
      ok: false,
      reason: "no-remote",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
