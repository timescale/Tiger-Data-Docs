# Doc tests

These tests run the SQL and the shell commands that a page shows to readers. The code fences on
the page are the test, so the test and the page cannot drift apart.

## Run the tests

You need Docker and the dependencies of the repository (`pnpm install`).

```bash
pnpm test:docs                       # all tests
pnpm test:docs -g real-time          # only the pages with "real-time" in the path
pnpm test:docs --project unit        # only the tests of the harness, no Docker needed
pnpm test:docs --project shell       # only the pages with shell fences
```

The run starts a `timescale/timescaledb-ha` container, gives each page a new database with the
`timescaledb` and `timescaledb_toolkit` extensions, and removes the container at the end. The image
is `IMAGE` in `lib/db.ts`. To use a different image, set `DOCS_TEST_IMAGE`:

```bash
DOCS_TEST_IMAGE=timescale/timescaledb-ha:pg18 pnpm test:docs
```

Each weekday, `.github/workflows/doc-tests-nightly.yml` runs the tests against several images, so a
new release that breaks a page shows up in a tracking issue with the `doc-tests` label. It also
runs the pages with shell fences on each machine that does not run by default (see
[Pages with shell fences](#pages-with-shell-fences)).

To use a server of your own, set `DOCS_TEST_PGURL` to a `postgres://` URL. The tests then use the
`psql` on your machine and create one database for each page on that server, and they ignore
`DOCS_TEST_IMAGE`.

Results go to `tests/docs/test-results/`. `junit.xml` is the JUnit report.

## Run the tests on Tiger Cloud

`DOCS_TEST_TARGET=cloud` runs the same pages on a new Tiger Cloud service. You need Docker, because
psql runs in a container of `IMAGE`, and an API key of a Tiger Cloud project:

```bash
DOCS_TEST_TARGET=cloud TIGER_PUBLIC_KEY=<PUBLIC_KEY> TIGER_SECRET_KEY=<SECRET_KEY> \
  DOCTEST_PROJECT_ID=<PROJECT_ID> pnpm test:docs
```

- The setup creates one service for each run and shard: the smallest size (0.5 CPU, 2 GB), in
  `us-east-1`, named `docs-ci-` and eight random characters. It sets a new password on the service:
  `DOCS_TEST_CLOUD_PASSWORD`, or a random one. The teardown deletes the service.
- The project can hold other services. `lib/cloud.ts` deletes a service only when its name starts
  with `docs-ci-`, and the run deletes only the service that it created.
- After a network error, HTTP 429 or HTTP 5xx, the setup and the teardown send the API request
  again, for up to two minutes, or until the service is ready. They send the create only once,
  because a second create can make a second service.
- The admin role of a service cannot create a database ("tsdb_admin: database ... is not an
  allowed database name"), so the pages take turns in `tsdb`, one at a time. The setup records what
  `tsdb` holds. Before each page, a reset removes everything that is not in that record: jobs,
  continuous aggregates, schemas, extensions, the objects in `public`, and database settings.
  The reset also drops each role whose name starts with a test ID (see
  [Names outside the database](#names-outside-the-database)), and other roles stay.
  The reset first stops the other sessions of the admin role in `tsdb`: a page that hits the time
  limit can leave a statement running there, with its locks. `reset.spec.ts` tests the reset. The
  local target runs it too, in a new database.
- A schema for each page does not work: pages grant on `public` by name, and two pages create the
  same extension.
- The admin role is not a superuser. A hidden fixture must work without one: for example, it
  cannot create an event trigger.
- A run takes about four minutes, one of them to create the service.
- The output of psql shows `<host>` for the host name of the service, which changes in each run.
- `DOCTEST_PROJECT_ID` is not a secret. In CI it is a configuration variable of the environment,
  and the public log of the job shows it.
- The target runs each opted-in page whose `products` include `cloud`, and skips the others.

Each weekday, the nightly workflow also runs the cloud target, with the keys of the GitHub
environment `doc-tests-cloud`. A cancelled run cannot delete its service, so the workflow then runs
`cloud-cleanup.ts`, which deletes the `docs-ci-` services that are older than three hours and lists
the `docs-ci-` services that are left. When it cannot delete a service, it tries the others, lists
the service with the error, and fails. To run only the cloud tests by hand, start the workflow with
`target` set to `cloud`:

```bash
gh workflow run doc-tests-nightly.yml -f target=cloud
```

### Opt a page out of the cloud target

When a statement on the page does not work on Tiger Cloud, the page cannot pass there. Give the
reason, with the error, in `skipCloud`. The cloud target reports the page as skipped, with the
reason:

```yaml
test:
  skipCloud: 'CREATE TABLESPACE fails: "permission denied to create tablespace"'
```

A hidden fixture that fails on Tiger Cloud is not a reason. Change the fixture so that it works on
both targets.

When only some fences cannot run there, and the page says so, give each of them `skipCloud` with
the reason and the error. The cloud target reports the fence as skipped. A check that reads what
such a fence did needs `skipCloud` too:

````mdx
```sql skipCloud='COPY from a file on the server: "permission denied to COPY from a file"'
COPY conditions FROM '/path/to/data.csv' WITH (FORMAT CSV, HEADER);
```
````

## Opt a page in

Add a `test` block to the frontmatter:

```yaml
test:
  vars: { VIEW_NAME: daily_counts }
```

Use `test: {}` when the page has no placeholders. The test then runs every `sql` fence on the page,
in page order, including the fences in imported partials. Each fence is one step, named by its file
and line, for example `src/partials/_pgcrypto.mdx:69`.

### Placeholders

The test replaces each `<NAME>` placeholder (upper snake case in angle brackets) with its value from
`test.vars`. A placeholder without a value fails the test. A word in angle brackets that is not upper
snake case, such as `<table_name>`, also fails: rename it to `<TABLE_NAME>`.

### Names outside the database

A role belongs to the whole server, not to the database of the page. Pages run at the same time on
one server, and on Tiger Cloud a role stays after the reset, so two pages that create the same
role collide. In a value of `test.vars`, `<TEST_ID>` is a name that is unique to the page and to the
run, such as `docs_1a2b3c4d_9f8e7d6c`. Use it for each role that the page creates:

```yaml
test:
  vars:
    ROLE_NAME: "<TEST_ID>_readaccess"
```

The visible fence keeps `<ROLE_NAME>`, which a reader fills. A fence in `<TestOnly>` can use
`<TEST_ID>` itself. The test drops each role whose name starts with the test ID of the page, with
what the role owns and its privileges: before the page, which removes the roles that an earlier run
left, and after the page passes. On Tiger Cloud, the reset before each page drops the roles of every
page. So a page needs no fixture that drops its roles. A role that a page creates under another name
stays.

### Fences that do not run

A fence that is not SQL to run, such as `psql` output in a `sql` fence, needs `notest` with a reason:

````mdx
```sql notest="psql output"
 username | crypttext
```
````

The test reports the fence as skipped, with the reason.

### Fixtures and assertions

Put the setup that the page assumes, and the checks that prove a statement worked, in `<TestOnly>`.
It renders nothing, so you can put it anywhere, also before the first visible fence of a page or a
partial. Its fences run in page order with the visible ones:

````mdx
import TestOnly from "@components/TestOnly.astro";

<TestOnly>
```sql
CREATE TABLE readings (ts TIMESTAMPTZ NOT NULL, reading DOUBLE PRECISION) WITH (tsdb.hypertable);
```

```sql expect=rows
SELECT 1 FROM timescaledb_information.hypertables WHERE hypertable_name = 'readings'
```

</TestOnly>
````

| Fence meta                        | The step passes when                                                    |
| --------------------------------- | ----------------------------------------------------------------------- |
| none                              | psql runs the fence without an error                                    |
| `expect=rows`                     | the last statement returns one row or more                              |
| `expect=no-rows`                  | the last statement returns no rows                                      |
| `expect=error error="text"`       | the fence fails, and its first error message contains `text`           |
| `expect=warning warning="text"`   | psql runs the fence without an error, and a WARNING message contains `text` |
| `expect=notice notice="text"`     | psql runs the fence without an error, and a NOTICE message contains `text`  |

A row check needs a query: a fence that holds only a psql command such as `\dx`, or only comments,
fails with "psql did not report a row count".

A message is the text after `ERROR:`, `WARNING:` or `NOTICE:` in the output of psql. The `DETAIL`,
`HINT` and `CONTEXT` lines, the messages of the other severities, and the `LINE` echo of the
statement are not part of it. Use `expect=warning` where the page says that a statement warns, so
the check does not go in a fixture of its own:

````mdx
```sql expect=warning warning="smaller than one second"
SELECT set_chunk_time_interval('readings', 999999);
```
````

`expect` can also go on a visible fence, for example on an example that the page says fails. An
unknown `expect` value or an unknown meta key fails the test before any SQL runs. The meta that
Expressive Code reads (`title`, `mark`, `ins`, `del`, `wrap`, and so on) is allowed and ignored.

The site build removes each `<TestOnly>` with the remark plugin
`src/plugins/remark-strip-test-only.ts`, before Expressive Code styles the code blocks.
`lib/test-only-render.test.ts` checks this for each page and partial that uses `<TestOnly>`.

## How a fence runs

- Every page gets a new, empty database. On Tiger Cloud, it gets `tsdb` after a reset.
- The fences of a page run in one psql, in page order, as a reader pastes them into one psql. A
  `SET`, a temporary table, a prepared statement, a psql variable and an open transaction carry over
  to the next fence, also between a visible fence and a fence in `<TestOnly>`. So a page needs no
  fixture that repeats a `SET` of the page.
- psql reads each fence from a file of its own (`lib/psql-session.ts`). A fence that ends without a
  semicolon runs its last statement at its end, and a fence that ends in a string fails alone: it
  cannot take the next fence with it.
- An error stops the fence and the test (`ON_ERROR_STOP=1`). The message names the line of the page,
  for example `psql:src/content/docs/build/page.mdx:42: ERROR:  ...`. A fence with `expect=error`
  runs with `ON_ERROR_STOP=0`: psql reports the error and runs the rest of the fence, as the psql of
  a reader does, and the next fence runs in the same session. A transaction that the error aborts
  stays aborted for the next fence, as it does for a reader.
- Each psql of the test runs with the time zone UTC, as on a new Tiger Cloud service, also on a
  server of your own with another time zone. The test sets `PGTZ` (`PSQL_ENV` in `lib/db.ts`), so
  a page needs no fixture for it. A `SET timezone` on the page changes it, as for a reader.
- The job scheduler of the database is stopped, so a job or a policy that the page creates runs
  only when a fence runs it, for example with `CALL run_job(...)`, and never between two fences.
  Without the stop, TimescaleDB starts a scheduler for a new database within a minute, at a moment
  that the test does not know. A page about jobs that run on their schedule lets the scheduler run:

  ```yaml
  test:
    backgroundJobs: true
  ```

  The owner of a database can stop and start its scheduler, so this works on Tiger Cloud too.
- With `DOCS_TEST_PGURL`, a failed page keeps its database until the next run, so you can look at
  it. The container is removed at the end of every run.

## Pages with shell fences

A `bash`, `shell` or `sh` fence on an opted-in page runs too, as the page shows it, in page order
with the `sql` fences. It runs on a machine: a container that the test starts with Docker, and
removes at the end. Each test gets a machine of its own. The test never starts a virtual machine
or a cloud instance. Name the machine in the frontmatter:

```yaml
test:
  machine: timescaledb
  vars: { PASSWORD: password }
```

A page without a machine fails when it has a shell fence that runs. A shell fence that is not a
command to run, such as output, needs `notest` with a reason, as a `sql` fence does.

| Machine       | What it is                                                                 | Runs by default |
| ------------- | -------------------------------------------------------------------------- | --------------- |
| `timescaledb` | The TimescaleDB image (`IMAGE` in `lib/db.ts`), as the user `postgres`     | yes             |
| `ubuntu`      | Ubuntu 24.04 with systemd, `sudo` and the user `reader`                    | no              |
| `debian`      | Debian 13 with systemd, `sudo` and the user `reader`                       | no              |
| `source`      | The `debian` machine, plus PostgreSQL 17 with its development files, CMake, a C compiler and git | no |
| `redhat`      | Red Hat UBI 9 with systemd, `sudo` and the user `reader`, as amd64         | no              |
| `rocky`       | Rocky Linux 9 with systemd, `sudo` and the user `reader`, as amd64         | no              |
| `fedora`      | Fedora 44 with systemd, `sudo` and the user `reader`, as amd64             | no              |
| `arch`        | Arch Linux with systemd, `sudo` and the user `reader`, as amd64            | no              |
| `docker`      | This computer, with its Docker, in a new empty folder                      | no              |
| `kind`        | This computer, with a new local Kubernetes cluster in `KUBECONFIG`         | no              |
| `macos-homebrew` | This Mac itself, with Homebrew, in a new empty folder: a host machine   | no, and not with `all` |
| `macos-macports` | This Mac itself, with MacPorts, in a new empty folder: a host machine   | no, and not with `all` |
| `windows`     | This Windows computer itself, with PostgreSQL from its installer: a host machine | no, and not with `all` |

`lib/machines.ts` defines the machines, and `machines/` holds the Dockerfiles. The machines that
do not run by default are slower, or use the Docker of this computer. Name them in
`DOCS_TEST_MACHINES`, separated by commas, or give `all`:

```bash
DOCS_TEST_MACHINES=ubuntu,debian pnpm test:docs --project shell
```

**Do not run a host machine on your own computer.** A host machine has no container: the page
installs packages on this computer, changes its shell configuration and starts services on it,
and the test does not undo any of it. So `all` does not include the host machines, and a host
machine runs only when `DOCS_TEST_MACHINES` gives its name. The nightly workflow runs each one on
a new runner, which is thrown away after the job: a GitHub-hosted macOS runner, or a RunsOn
Windows runner. A host machine skips its tests on another operating system.

The `timescaledb` machine runs the server beside the main process of the container, so a page
can stop, start and restart it with `pg_ctl`. An install machine has the operating system, an
init system, `sudo` and a time zone, and nothing else: the guide must install each package that it
uses. The `source` machine is the exception: it also has what the guide to build from source lists
as its prerequisites, and the commands of the guide build TimescaleDB. The RPM packages of TimescaleDB, the Fedora packages of PostgreSQL and the image of Arch
Linux exist for x86_64 only, so the `redhat`, `rocky`, `fedora` and `arch` machines run as amd64:
on an x64 runner in the nightly workflow, and under Rosetta on Apple silicon. The `arch` machine
does not boot under Rosetta, because its systemd exits at start there.

The `docker` machine uses the Docker of this computer, so its pages take a lock and run one at a
time. A page there must stop when the container name that it uses is taken, and remove only the
containers that it created. The `kind` machine needs `kind` and `kubectl`, which `mise.toml` pins.

The host machines take the same lock. Their shell is bash, as on the other machines, and it gets
the environment of the test, so it finds the tools that are in the `PATH` of the test. The macOS
runner of GitHub has Homebrew. It does not have MacPorts, so the nightly job of the
`macos-macports` machine runs the MacPorts installer first, as the guide tells the reader to do.
The tests on one host machine share the computer: a test sees what the tests before it installed.

### A guide that is prose: Windows

The Windows install guide tells the reader to run installers and complete a wizard, and its only
command is one PowerShell fence. Windows also has no pseudo-terminal for `lib/pty-bridge.py`. So
the `windows` machine has a spec of its own, `windows.spec.ts`, and `shell.spec.ts` leaves the
variants on that machine to it (`spec` in `lib/machines.ts`). The variant names the machine as any
other variant does: `Windows: windows`.

The spec does each step as a reader does, and `lib/windows.ts` reads from the page each fence,
name, path and link that it uses:

- The fences of the path, in page order: the PowerShell fence that restarts the service
  `postgresql-x64-<version>`, which also gives the PostgreSQL version, then the psql fence, then
  the sql fences. A fence of another kind fails the test, because the spec does not run it.
- The names in code font that it uses: `setup.exe`, `Run as Administrator`, `timescaledb-tune`,
  `pg_config`, `<install_dir>\timescaledb`, and the paths of the bin folder and of
  `postgresql.conf`.
- The link to the GitHub releases page on the Windows path, where the page sends the reader for
  the installer. The spec downloads `timescaledb-postgresql-<version>-windows-amd64.zip` from
  `<the link>/latest/download/`. The name of the file is the naming of the release assets, not
  text of the page. When the latest release has no such file, the download fails. A link to a
  releases page on another path, such as the source build, does not count.

When the page changes one of them, the test fails before anything runs, also in the default run,
where the machine is skipped. The nightly job installs PostgreSQL first, with its installer, as
the guide tells the reader to do. Then the spec checks that `pg_config` runs (and adds the bin
folder to the `Path` when it does not, as the guide says), downloads and unzips the installer,
runs `setup.exe` and answers its wizard (yes to `timescaledb-tune` and its recommendations, and
the path of `postgresql.conf`), runs the PowerShell fence, runs each sql fence as the input of the
psql fence, and checks that the database has the TimescaleDB version of the download.

### The terminal of the reader

The shell fences of a test run in one interactive bash on a pseudo-terminal, so the working
directory and the exported variables carry over from one fence to the next. The test types each
line, and waits until the line is done. A command that exits with a status other than 0 fails the
step. The test needs `python3` on this computer for the terminal (`lib/pty-bridge.py`).

When a command opens `psql`, the next `sql` fences go to that psql, as a reader types them, until
a shell fence comes. A shell fence that starts with a backslash (`\password postgres`) goes to
psql too. Any other shell fence quits psql first. A `sql` fence when no psql is open runs in a
psql of its own, on the `postgres` database of the machine. A fence in `<TestOnly>`, and a fence
with `expect=rows` or `expect=no-rows`, always run in that psql of their own, as the superuser:
they do not see the user, the database or the open transaction of the psql that the page opened.

A command that asks a question waits for an answer. Give the answers in the fence meta. The test
types the reply each time the prompt text appears. `<Enter>`, `<Ctrl-C>` and `<Ctrl-D>` are keys.
A placeholder in a reply comes from `test.vars`:

````mdx
```bash answer="Do you want to continue? [Y/n] => Y" answer="Password: => <PASSWORD>"
sudo apt install postgresql-client-18
```
````

A prompt that no answer covers stops the command, and the step fails after five minutes without
output (`DOCS_TEST_IDLE_SECONDS`), with the last output in the message.

A command that the page says fails, or that reports errors that the page says to ignore, needs
`expect=error error="text"`, as a `sql` fence does: the step passes when a command of the fence
exits with a status other than 0, and the output of the fence contains the text.

A command that keeps running, such as a server in the foreground, needs `ready` with the text
that it prints when it is ready. The step passes when the text appears, and the command runs on
while the next fences with `user` check it. The next fence that needs the terminal stops it with
Ctrl-C, as a reader does:

````mdx
```bash ready="listening on IPv4 address"
docker run -i -t -e POSTGRES_PASSWORD=<PASSWORD> timescale/timescaledb:latest-pg18
```
````

### Shell fixtures

A shell fence in `<TestOnly>` runs in the same terminal. These keys change that:

| Fence meta  | The fence                                                                        |
| ----------- | -------------------------------------------------------------------------------- |
| `outside`   | runs in a shell of its own, beside the terminal, with no answers                 |
| `user=root` | runs beside the terminal, as that user                                           |
| `cleanup`   | runs beside the terminal at the end of the test, also after a failure, if the test got to it |

A fence beside the terminal leaves the psql of the reader open, and a command with `ready`
running, so use it for a check in the middle of a procedure. It starts in the folder where the
terminal started, without the variables that the terminal exported.

A `sql` fence in `<TestOnly>` never goes to the psql of the terminal, so a check does not change
what the reader's psql shows. To check a database that the reader's psql connected to, use a shell
fence, or connect in the fence with `\c`.

### Pages with tabs

A page whose tabs give different commands, such as an install guide, has one test for each path
through the tabs. Give each path in `variants`: join the tab labels with ` > `, and give the
machine, or the reason why the test does not run that path:

```yaml
test:
  variants:
    Linux > Ubuntu: ubuntu
    Docker > TimescaleDB-HA: docker
    macOS > Homebrew: { skip: "the machines are Linux containers" }
```

A variant takes one tab in each `<Tabs>` that it reaches, also in partials, and runs the fences
outside the tabs. A variant that takes no tab of a `<Tabs>` it reaches fails, so a new tab cannot
go untested without a word. When a `<Tabs>` has tabs for two labels of the path, the variant takes
the one that comes first in the path. For example, `Source > Linux` takes `Source` in the outer
tabs, which also have a `Linux` tab, and `Linux` in the tabs inside `Source`. A label of the path
that the walk does not take fails the variant.

When a variant needs other values for some placeholders, give the machine and those values. They
replace the values of `test.vars` for that variant only:

```yaml
test:
  vars: { USERNAME: postgres }
  variants:
    Linux > Ubuntu: ubuntu
    macOS > Homebrew: { machine: macos-homebrew, vars: { USERNAME: $USER } }
```

On the cloud target there is no machine. A page with a machine and `cloud` in its products runs its
`sql` fences on the Tiger Cloud service, in one psql, and skips its shell fences,
with the reason. A page with variants runs on its machines only.

## Console tests

A procedure in Tiger Cloud Console is prose ("Click `Settings`"), not a code fence, so its test is a
Playwright spec in `tests/docs/console/`: one spec for each page or partial. `pnpm test:docs` does not
run these specs and starts no browser.

### Run the Console tests

You need the Console account of the doc tests, which logs in with a password (an account with SSO
cannot), and an API key of its project. Put the values in `tests/docs/.auth/console.env`, which git
ignores. The docs team fills the file from its password manager, for example with
`op inject -i <TEMPLATE> -o tests/docs/.auth/console.env --file-mode 0600`.

```bash
CONSOLE_EMAIL=<EMAIL>
CONSOLE_PASSWORD=<PASSWORD>
TIGER_PUBLIC_KEY=<PUBLIC_KEY>
TIGER_SECRET_KEY=<SECRET_KEY>
DOCTEST_PROJECT_ID=<PROJECT_ID>
```

A variable in the environment wins over the file. Then:

```bash
pnpm exec playwright install chromium   # once, the browser of the pinned Playwright
pnpm test:console                       # all specs
pnpm test:console -g privatelink        # only the specs with "privatelink" in the name
pnpm test:console --headed              # show the browser
pnpm test:console --list                # load the specs and check their labels, with no browser
```

- The first run logs in with the password and saves the session to `tests/docs/.auth/state.json`.
  A later run uses the saved session while Console accepts it, and logs in again when it does not.
- Each run creates two services through the API: the smallest size, in `us-east-1`, named
  `docs-ci-`, the tag of the run and four random characters. Each takes about one minute, and its
  teardown deletes it, with its HA replicas and read replica sets. Playwright runs no teardown
  after its global timeout, so each Console job of the nightly workflow also deletes the services
  of its run in a step after the tests, which finds them by the tag of the run in their names
  (`console/cleanup-run.ts`). The project `console` uses the first service: the
  specs that read, the specs that change the service itself, and the specs of project objects.
  The project `console replicas` uses the second: the specs that make a service or a replica,
  which take the longest. A spec selects its service by its exact name, and the run refuses a
  service whose name does not start with `docs-ci-`: the project holds services that other people
  use.
- Playwright runs the projects in phases, and a project starts when the whole phase before it
  ends. So both services come first, and then the two projects run at the same time. The specs of
  one project run one at a time. Before each test that uses the service of the run, the fixture
  waits up to 5 minutes until the API says that the service is `READY` and each of its read
  replica sets is active (`waitForService` in `console/service.ts`): an earlier test can leave
  the service changing. The log says when a test had to wait, how long, and the status that it saw.
- In `console replicas`, the wizard spec and the fork spec each make a service with a name of the
  run that the test types, and the read scaling spec makes a read replica set. Each deletes what
  it made after the test, also after a failure. One spec runs at a time in the project, so no more
  than three `docs-ci-` services exist at a time: the two services of the run and one more.
- While the IP allow list spec has its list on the first service, the service takes connections
  from the documentation range `203.0.113.0/24` only. No other spec uses the service then: the
  project `console` runs one spec at a time.
- `DOCS_TEST_CONSOLE_CLOUD=azure pnpm test:console` runs the Azure lane instead: the specs in
  `AZURE_SPECS` of `console/playwright.config.ts`, one at a time, on one service in the Azure
  region `az-germanywestcentral` (`lib/cloud.ts`): the region where the project already has an Azure
  service. These are the specs of the sources that a page under
  `tiger-cloud-azure/` renders, and that act on a service; the specs of project objects (settings,
  members, client credentials) do the same on both clouds, and run on AWS only. The Azure
  PrivateLink spec runs in the Azure lane only. With one service and one spec at a time, no more
  than two `docs-ci-` services exist at a time. `DOCS_TEST_CONSOLE_AZURE_SERVICE` names a service
  to keep, as for the other lanes.
- The setup sets a password on each service: `DOCS_TEST_CONSOLE_DB_PASSWORD`, or a random one. CI
  sets it and masks it.
- `--project console` or `-g <name>` runs only some specs, and the run creates only the services
  that they need.
- To keep one service while you write a spec, create a `docs-ci-` service and set
  `DOCS_TEST_CONSOLE_SERVICE` (or `DOCS_TEST_CONSOLE_REPLICA_SERVICE` for the replica specs) to its
  name. The run uses it and does not delete it. Delete it when you finish.
- `DOCS_TEST_CONSOLE_TRACE=on` records a trace of each test in `tests/docs/test-results/console/`.
  Open one with `pnpm exec playwright show-trace <TRACE_ZIP>`. A trace holds the session cookies, the
  request headers and the text of each page: do not share it or commit it. CI refuses the variable.

### Tests that act on the project

Some steps act outside the services of the run, on objects of the project that other people use.
They run only when `DOCS_TEST_PROJECT_ACTIONS` is `true`, and they skip with a reason when it is not.
Each one undoes its work in a teardown that also runs after a failure, confirms in a new answer of
Console that the work is undone, and prints what it removed. A teardown does not use the controls
that its test checks: it sends the calls of those controls itself (`callConsole`, `calls.ts`), from
the page, so that the guard checks them too. When it cannot confirm, the test fails
and says what to remove by hand. The guard (`guard.ts`) lets each mutation through only for the
object that the same test made, which the fixture learns from the answer of Console to the create.

| Step | What it touches | How the test undoes it |
| --- | --- | --- |
| Client credentials page: create a credential, rename it, delete it | A new key pair of the project. The test prints at most the last four characters of its public key. | The test deletes it with the controls of the page. When it is still there, the teardown deletes it by its public key with the call that the delete button sends, then with the controls of the page, and confirms that the key is gone. When a test loses track of a credential, no later test of the run creates one. |
| Fork page, CI/CD section: create a credential | The same | The teardown deletes it by its public key with the call that the delete button sends, then with the controls of the page when the key is still there, and confirms that it is gone. |
| Members page: invite, resend, remove the invitation | An invitation to `DOCTEST_INPUT_INVITE_EMAIL`, with the role Viewer. Console sends an email to that address. | The test removes the invitation with the controls of the page. The teardown reads the invitations with a call of its own, cancels by its ID each invitation that did not exist before the test invited, with the call of the remove control, and confirms that it is gone. |
| Members page: change the role of a member | The role of the member `DOCTEST_INPUT_ROLE_EMAIL` | The teardown sets the role of before by the user ID with the call of the role control, then with the drop-down of the page when the role is still other, and confirms it. |

Each teardown prints which path did the work: `by direct call` or `by fallback (the controls of the
page)`. So the log of a run with the switch on shows whether the direct calls `DeletePATRecord` and
`UpdateUserRole` work: in such a run, the teardown undoes the credential of the fork page and the
role. A call that fails GraphQL validation prints the message of the error, which names types and
fields, with any value hidden; any other failure prints the status and the number of errors
(`callFailure` in `calls.ts`).

The members specs read the addresses from the environment. Each is a secret: no locator, field fill
or message of the tests holds one.

- `DOCTEST_INPUT_INVITE_EMAIL`: an address that the owner of the project controls.
- `DOCTEST_INPUT_ROLE_EMAIL`: a member who accepted an invitation, and who is not the owner.
- `DOCTEST_INPUT_OWNER_EMAIL`: the owner. The tests never invite or change this address, or the
  address that they log in with.

When an address is not set, the step that needs it skips with a reason. If an invitation to
`DOCTEST_INPUT_INVITE_EMAIL` exists before the test, the test skips: it touches only its own.

These steps are on by default, because they act on the run's own services or create nothing: the
IP allow list (a `docs-ci-` list with the range `203.0.113.0/24`, on the run's first service; the
test detaches it and deletes it with the steps of the page, then makes a second list of the same
kind with the call of Console, and the teardown deletes each list of the test with the call of
Console, then with the page when a list is still there), the fork (a `docs-ci-` fork of the run's
second service, then deleted), and the steps that only read a page or open a dialog that creates
nothing.

When the teardown of the IP allow list spec fails, its list stays in the project. So before the
test creates its list, it reads the lists, and it deletes each list of an earlier run with the calls
of Console, confirms that it is gone, and prints `Deleted the IP allow list of an earlier run`. A
list is of an earlier run only when each of these is true: its name starts with `docs-ci-`, its
only range is `203.0.113.0/24`, and it is attached to no service or to the run's own service only
(`isLeftoverList` in `console/learn.ts`). This is not a sweep of the project. The rule selects only
lists that the tests made, by the name contract that the cleanup of `docs-ci-` services uses too,
and such a list lets no real network in. The guard keeps the IDs of these lists apart from the ID
of the test's own list, and lets a call through for them only to detach one from the run's service
and to delete it, never to change or attach it. The test never touches any other list: a
`docs-ci-` list with another range or on another service fails the test with its name, and a list
with the range and another name makes the test skip. The two Console jobs of CI share one
concurrency group, so two runs in CI never overlap. Do not run this spec locally while CI runs it:
to each run, a detached list of the other run looks like a list of an earlier run.

The code turns these steps off: when `DOCS_TEST_PROJECT_ACTIONS` is not set, they skip, as in a
local run. In CI, the job `console` reads it from the variable of the same name of the environment
`doc-tests-cloud`, which is `true`: so the scheduled run runs these steps. The Azure job runs none of
them. A manual run sets the switch for that run alone, with the input `project_actions`, which is
`false` unless you give it:

```bash
gh workflow run doc-tests-nightly.yml -f target=console -f project_actions=true
```

### Write a Console spec

Bind the spec to its page with `bindPage` of `console.ts`. `doc.label()` returns the label, for a
locator. It fails the spec when Playwright loads it, before a browser starts, if the page and the
partials that it renders do not show that exact text in code font. So when the page renames a
control, the spec fails until it uses the new name, and when Console renames the control, the
locator fails. Call `bindPage` and `doc.label()` at the top of the spec: in a test body, they fail.

`bindPage` also takes what the spec does with each procedure of the page: the procedures that its
tests run (`covers`), and the procedures that no test runs, each with the reason (`skips`). A
procedure is a `NumberedList`, named by the heading above it, as a reader sees it, and by its tab
when the heading is outside the tabs: `"Manage forks > Tiger CLI"` (`tests/docs/lib/procedures.ts`).
A heading alone names all its tabs. When the page has a procedure that the spec does not name, the
spec fails as it loads, with the page, the procedure and what to add, so `pnpm test:console --list`
fails on the pull request. Each skip becomes a skipped test, with the procedure and the reason in
its title. A part of a covered procedure that no test runs, or an instruction outside a procedure,
is a `test.skip("<what>: <reason>", () => {})` at the end of the spec: never only a comment.

```ts
import { bindPage, expect, expectPath, openProject, test } from "./console.ts";

const doc = bindPage("src/content/docs/integrate/find-connection-details.mdx", {
  covers: ["Create client credentials"],
  skips: { "Find your project and service ID": "the controls that show the IDs have no name" },
});
const SETTINGS = doc.label("Settings");
const CREATE_CREDENTIALS = doc.label("Create credentials");

test("the project settings have the control that creates client credentials", async ({ page }) => {
  await openProject(page);
  await page.getByRole("tab", { name: SETTINGS, exact: true }).click();
  await expectPath(page, /^\/projects\/<project>\/settings$/);
  await expect(page.getByRole("button", { name: CREATE_CREDENTIALS, exact: true })).toBeEnabled();
});
```

A module that several specs share binds a page with `bindLabels` of `lib/labels.ts`: labels and
fences only.

- Use `test` and the helpers of `console.ts`: `openProject`, `selectService` (the run's service, by
  its exact name), `openSqlEditor` (it checks that the editor runs on the run's service),
  `closeSqlEditor` (Console keeps the editor open for the user, and the open editor covers the
  foot of a service page), `openServiceTab` (a top tab of a service page, such as `Operations`:
  it checks that the page moved to the tab, and clicks once more, with a line in the log, when a
  click did not take), `expectPath`, `chooseOption` (a Console drop-down), and `expectServing`
  (wait until the service runs SQL again).
- A statement that the page shows in a `sql` fence comes from `doc.fence("SELECT ...")`, which
  fails the spec as it loads when no fence of the page has that statement.
- Find controls by role and accessible name, and use web-first assertions. Do not use fixed waits
  such as `waitForTimeout`.
- The repository and the logs of CI are public, and Console shows emails, connection strings and
  keys. Assert with `toBeVisible`, `toBeEnabled` or `toBeChecked` on a locator that names the expected
  text: these print the locator, not the page. Do not use `toHaveText` or `toContainText` on text
  that Console shows. Check a query by its row count, with a query that returns a row only when the
  check passes.
- The page fixture refuses each Console API call that writes, before it leaves the browser, and
  fails the test with the name of the call. Two kinds of call are allowed for every spec
  (`guard.ts`): the layout preference of the user, and the statements of the SQL editor on the
  run's own service, on its read replica sets, or on a service that the same test made (the
  service of the wizard, or a fork), whose ID the fixture learns from the answer of Console.
- A mutation that acts on the project, such as `CreatePATRecord` or `ConfigureIPAllowList`, has its
  own rule in `PROJECT_RULES` of `guard.ts`. A change or a delete passes only for an object that
  the same test made: the fixture `made` learns its ID from the answer of Console to the create.
  The one other case is the delete of an IP allow list of an earlier run (see
  [Tests that act on the project](#tests-that-act-on-the-project)).
- Some values must not show in a log: an address, a key, or a name that can look like a key.
  Playwright prints a locator and the value of a failed `fill` in its errors. So find the row of
  such a value with `markRows`, which marks it in the page, and type such a value with
  `typeSecret`.
- A spec that changes its own service names the Console mutations that it sends, with
  `test.use({ allowedMutations: ["ToggleService"] })`. The guard lets such a mutation through only
  when its variables name the run's service or one of its read replica sets, when each value of a
  key such as `serviceId` is one of them, and when a new service that it names starts with
  `docs-ci-`. A spec learns the name of a mutation from the refusal. A mutation that the spec also
  names in `replicaSetOnlyMutations` passes for a read replica set of the run's service only, never
  for the service itself: the read scaling spec may delete its replica set, not its service.
- A spec that acts on the project outside the services of the run calls `needProjectActions()`
  first (see [Tests that act on the project](#tests-that-act-on-the-project)).
- The specs of a project run one after the other on one service, and the teardown deletes the
  service at the end of the run. Not every spec puts its service back. A new spec that changes
  something the next specs use puts it back in the test, and in a `test.afterEach` for a test
  that fails half way. A spec that needs a plain state makes it, for example it drops a table
  before it creates it. Today:
  - Put back in the test and after a failure: the HA replica (`ha-high-availability`,
    `tiger-cloud-essentials`), the read replica set (`ha-read-scaling`), the pooler and its role
    (`connection-pooling`), the IP allow list (`security-ip-allow-list`), a paused service
    (`service-management`), passwordless access (`security-passwordless-access`), and the two
    tables of the import of Console, which the psql tab makes again (`tiger-cloud-essentials`).
  - Put back in the test only: the compute size (`change-resources`), the environment
    (`service-management`), and the `conditions` table, which `quickstart-5-minutes` drops before
    and after.
  - Not put back: `timescaledb.max_background_workers`, one higher (`customize-configuration`);
    the table `sensor_readings`, its retention job and the extension `pg_stat_statements`
    (`monitoring`); the roles `readaccess` and `read_user` (`ha-read-scaling`); the sample tables,
    the continuous aggregate, tiered storage and the tiering policy (`tiger-cloud-essentials`).
- A page that also gives a command, such as `psql` or `openssl`, runs it in the terminal of a reader:
  `ConsoleTerminal` in `console/terminal.ts` starts a container of the pinned image (`IMAGE` in
  `lib/db.ts`, which has psql, openssl, curl and unzip) and drives its shell with the shell tier's
  `Session`. Bind each command with `doc.fence()` and fill its placeholders in the spec. Pass a
  password or a connection string to `open()` in `env`, and refer to it as a variable in the
  command, so no command line holds it. Each error has the values of `env` and of `secrets`
  (such as the host name, which holds the ID of the project) replaced.
- A file that Console downloads, such as the config file of a service, holds a password. Save it
  with `testInfo.outputPath()`, in the git-ignored output folder, and delete it after the test.

Each weekday, the nightly workflow runs the Console tests in the job `console`, then the Azure lane
in the job `console-azure`, with the secrets of the GitHub environment `doc-tests-cloud`. The two
jobs share one concurrency group, so one runs at a time. The job `doc-tests-cloud-azure` also runs
the SQL of the pages under `tiger-cloud-azure/` (pgcrypto, PostGIS, the read-only role) on a new
service in the Azure region: an extension or a role can differ by cloud. To run only the Console
tests by hand (`target=console` runs both clouds, `target=azure` the Azure jobs alone):

```bash
gh workflow run doc-tests-nightly.yml -f target=console
```

#### Screenshots of failed Console tests

The jobs upload no trace and no video: a trace holds the session cookies and the request bodies.
In CI, Playwright takes a screenshot of each failed test. After the tests, the job packs the
screenshots into one zip with AES-256 encryption (`console/pack-screenshots.sh`, with 7-Zip from
`mise.toml`), deletes the PNG files, and uploads only the zip, as the artifact
`console-screenshots-aws` or `console-screenshots-azure`, for 7 days. The password is the secret
`DOCS_TEST_ARTIFACT_PASSWORD` of the environment `doc-tests-cloud`. Without it, the job uploads
nothing, and a notice says so. The artifacts of this repository are public: the encryption is what
keeps the screenshots private.

To open an archive, download it from the run page, then:

- macOS: `7zz x <ARCHIVE>.zip` (`CI=1 mise install 7zip` installs it), Keka, or The Unarchiver.
  Archive Utility, which opens a zip in Finder, cannot open an AES-256 zip.
- Windows: 7-Zip or WinRAR. File Explorer may not open an AES-256 zip.
- Linux: `7zz x <ARCHIVE>.zip`.

To check this path with no real failure, a manual run can make one harmless test fail on purpose
in each Console job (`console/fail-on-purpose.spec.ts`): it opens the services list and fails, so
the archive holds a screenshot of Console.

```bash
gh workflow run doc-tests-nightly.yml -f target=console -f fail_on_purpose=true
```

A screenshot shows what Console showed when the test failed: an email address, a connection
string, a host name with the ID of the project, or a key can be on it. Treat the opened files as
secrets: do not commit them, paste them in an issue or a chat, or keep them after you have read
them.
