# PlatformIO pre-script. ESP-IDF's CMake runs `git describe` inside the
# framework package folder. If a parent folder (for example a home folder
# kept in git) is a repository without commits, CMake fails with
# "grabRef.cmake ... head-ref". Stop git from looking above PlatformIO's
# own folder. Harmless when no such parent repository exists.
import os

Import("env")  # noqa: F821  (provided by PlatformIO)

core_dir = env.subst("$PROJECT_CORE_DIR")  # noqa: F821
ceiling = os.environ.get("GIT_CEILING_DIRECTORIES")
value = core_dir if not ceiling else ceiling + os.pathsep + core_dir
os.environ["GIT_CEILING_DIRECTORIES"] = value
env["ENV"]["GIT_CEILING_DIRECTORIES"] = value  # noqa: F821
