import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.provider.SetProperty
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.TaskAction

/**
 * Fails when a module's main classpath breaks the module rules: a project dependency
 * outside the allowed set, a framework artifact, or (for contracts) any library at all.
 *
 * Dependencies are given as "project :name" or "module group:artifact" strings.
 */
abstract class VerifyModuleBoundaries : DefaultTask() {

    @get:Input
    abstract val modulePath: Property<String>

    @get:Input
    abstract val allowedProjects: SetProperty<String>

    @get:Input
    abstract val allowLibraries: Property<Boolean>

    @get:Input
    abstract val forbiddenGroupPrefixes: ListProperty<String>

    @get:Input
    abstract val resolvedDependencies: SetProperty<String>

    @TaskAction
    fun verify() {
        val allowed = allowedProjects.get()
        val violations = resolvedDependencies.get().sorted().mapNotNull { dependency ->
            when {
                dependency.startsWith("project ") -> {
                    val path = dependency.removePrefix("project ")
                    if (path == modulePath.get() || path in allowed) null
                    else "$dependency is not an allowed project dependency (allowed: ${allowed.sorted()})"
                }
                !allowLibraries.get() -> "$dependency: this module may not depend on any library"
                forbiddenGroupPrefixes.get().any { dependency.removePrefix("module ").startsWith(it) } ->
                    "$dependency is a framework or infrastructure library"
                else -> null
            }
        }
        if (violations.isNotEmpty()) {
            throw GradleException(
                "Module boundary violation in ${modulePath.get()} (see CONTRIBUTING.md):\n" +
                    violations.joinToString("\n") { "  - $it" }
            )
        }
    }
}
