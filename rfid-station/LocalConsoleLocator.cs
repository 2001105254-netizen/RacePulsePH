using System;
using System.IO;

namespace RacePulseTimingStation
{
    public sealed class LocalConsolePackage
    {
        public string NodePath { get; set; } = "";
        public string ServerPath { get; set; } = "";
        public string WorkingDirectory { get; set; } = "";
        public string SourceDescription { get; set; } = "";
        public bool IsBundledRuntime { get; set; }
    }

    public static class LocalConsoleLocator
    {
        private const int MaxParentTraversalDepth = 6;

        public static bool TryResolve(string baseDirectory, out LocalConsolePackage package)
        {
            package = null;
            if (string.IsNullOrWhiteSpace(baseDirectory))
                return false;

            string current;
            try
            {
                current = Path.GetFullPath(baseDirectory.Trim());
            }
            catch
            {
                return false;
            }

            if (TryResolvePackagedDirectory(current, "application folder", out package))
                return true;

            var cursor = Directory.Exists(current) ? new DirectoryInfo(current) : new DirectoryInfo(Path.GetDirectoryName(current) ?? current);
            for (var depth = 0; depth <= MaxParentTraversalDepth && cursor != null; depth++)
            {
                var stagedReleaseDir = Path.Combine(cursor.FullName, "release", "RacePulseTimingStation");
                if (TryResolvePackagedDirectory(stagedReleaseDir, "staged release (" + stagedReleaseDir + ")", out package))
                    return true;

                if (depth > 0 && TryResolvePackagedDirectory(cursor.FullName, "packaged parent (" + cursor.FullName + ")", out package))
                    return true;

                if (TryResolveBuiltRepoDirectory(cursor.FullName, out package))
                    return true;

                cursor = cursor.Parent;
            }

            return false;
        }

        private static bool TryResolvePackagedDirectory(string directory, string sourceDescription, out LocalConsolePackage package)
        {
            package = null;
            if (string.IsNullOrWhiteSpace(directory))
                return false;

            var nodePath = Path.Combine(directory, "runtime", "node.exe");
            var serverPath = Path.Combine(directory, "app", "server.cjs");
            var indexPath = Path.Combine(directory, "app", "dist", "index.html");
            if (!File.Exists(nodePath) || !File.Exists(serverPath) || !File.Exists(indexPath))
                return false;

            package = new LocalConsolePackage
            {
                NodePath = nodePath,
                ServerPath = serverPath,
                WorkingDirectory = Path.Combine(directory, "app"),
                SourceDescription = sourceDescription,
                IsBundledRuntime = true
            };
            return true;
        }

        private static bool TryResolveBuiltRepoDirectory(string repoDir, out LocalConsolePackage package)
        {
            package = null;
            if (string.IsNullOrWhiteSpace(repoDir))
                return false;

            var serverPath = Path.Combine(repoDir, "dist", "server.cjs");
            var indexPath = Path.Combine(repoDir, "dist", "index.html");
            if (!File.Exists(serverPath) || !File.Exists(indexPath))
                return false;

            var bundledNodeCandidates = new[]
            {
                Path.Combine(repoDir, "release", "RacePulseTimingStation", "runtime", "node.exe"),
                Path.Combine(repoDir, "runtime", "node.exe")
            };

            foreach (var candidate in bundledNodeCandidates)
            {
                if (File.Exists(candidate))
                {
                    package = new LocalConsolePackage
                    {
                        NodePath = candidate,
                        ServerPath = serverPath,
                        WorkingDirectory = repoDir,
                        SourceDescription = "workspace dist build (" + repoDir + ")",
                        IsBundledRuntime = true
                    };
                    return true;
                }
            }

            var pathNode = FindNodeOnPath();
            if (!string.IsNullOrWhiteSpace(pathNode))
            {
                package = new LocalConsolePackage
                {
                    NodePath = pathNode,
                    ServerPath = serverPath,
                    WorkingDirectory = repoDir,
                    SourceDescription = "workspace dist build with system Node (" + repoDir + ")",
                    IsBundledRuntime = false
                };
                return true;
            }

            return false;
        }

        private static string FindNodeOnPath()
        {
            var pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (var rawEntry in pathEnv.Split(Path.PathSeparator))
            {
                var entry = rawEntry.Trim().Trim('"');
                if (string.IsNullOrEmpty(entry))
                    continue;
                try
                {
                    var candidate = Path.Combine(entry, "node.exe");
                    if (File.Exists(candidate))
                        return candidate;
                }
                catch
                {
                    // Ignore malformed PATH entries.
                }
            }
            return null;
        }
    }
}
