// Build-level module rules. The ArchUnit tests in each module check the same rules at import level.
// Changing this table changes the architecture: it needs approval from all three owners.
import org.gradle.api.artifacts.component.ModuleComponentIdentifier
import org.gradle.api.artifacts.component.ProjectComponentIdentifier
import org.gradle.api.artifacts.result.ResolvedComponentResult
import org.gradle.api.artifacts.result.ResolvedDependencyResult

plugins {
    java
}

val allowedProjectDependencies = mapOf(
    ":contracts" to emptySet(),
    ":engine" to setOf(":contracts"),
    ":storage" to setOf(":contracts"),
    ":simulator" to setOf(":contracts", ":engine", ":storage"),
)

val frameworkGroupPrefixes = listOf(
    "org.springframework",
    "jakarta.",
    "org.apache.kafka",
    "org.postgresql",
    "org.hibernate",
)

val projectPath: String = project.path
val allowed = allowedProjectDependencies[projectPath]
    ?: throw GradleException("No module boundary rules for $projectPath; add them to module-boundaries.gradle.kts")

fun collectDependencies(root: ResolvedComponentResult): Set<String> {
    val seen = mutableSetOf<ResolvedComponentResult>()
    val queue = ArrayDeque(listOf(root))
    while (queue.isNotEmpty()) {
        val component = queue.removeFirst()
        if (!seen.add(component)) continue
        component.dependencies.filterIsInstance<ResolvedDependencyResult>().forEach { queue.add(it.selected) }
    }
    return seen.mapNotNull { component ->
        when (val id = component.id) {
            is ProjectComponentIdentifier -> "project ${id.projectPath}"
            is ModuleComponentIdentifier -> "module ${id.group}:${id.module}"
            else -> null
        }
    }.toSet()
}

val verifyModuleBoundaries = tasks.register<VerifyModuleBoundaries>("verifyModuleBoundaries") {
    group = "verification"
    description = "Checks that this module only depends on what the module rules allow."
    modulePath = projectPath
    allowedProjects = allowed
    allowLibraries = projectPath != ":contracts"
    forbiddenGroupPrefixes = frameworkGroupPrefixes
    listOf("compileClasspath", "runtimeClasspath").forEach { name ->
        resolvedDependencies.addAll(
            configurations.named(name).flatMap { it.incoming.resolutionResult.rootComponent }.map(::collectDependencies)
        )
    }
}

tasks.named("check") {
    dependsOn(verifyModuleBoundaries)
}
