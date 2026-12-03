package dev.glassvault.engine;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;

import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

/**
 * Module rules for engine, checked on every build. See CONTRIBUTING.md.
 * The same rules are checked at build level by the verifyModuleBoundaries task.
 */
@AnalyzeClasses(packages = "dev.glassvault.engine", importOptions = ImportOption.DoNotIncludeTests.class)
class ArchitectureTest {

    @ArchTest
    static final ArchRule usesNoFramework = noClasses()
            .should().dependOnClassesThat().resideInAnyPackage(
                    "org.springframework..",
                    "jakarta..",
                    "org.apache.kafka..",
                    "org.postgresql..",
                    "org.hibernate..")
            .because("engine is plain Java: no framework, messaging or database code")
            .allowEmptyShould(true);

    @ArchTest
    static final ArchRule dependsOnlyOnAllowedModules = noClasses()
            .should().dependOnClassesThat().resideInAnyPackage(
                    "dev.glassvault.storage..",
                    "dev.glassvault.simulator..",
                    "dev.glassvault.api..")
            .because("engine may depend only on contracts")
            .allowEmptyShould(true);
}
