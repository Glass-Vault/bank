package dev.glassvault.contracts;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.classes;

import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

/**
 * Module rules for contracts, checked on every build. See CONTRIBUTING.md.
 * The same rule is checked at build level by the verifyModuleBoundaries task.
 */
@AnalyzeClasses(packages = "dev.glassvault.contracts", importOptions = ImportOption.DoNotIncludeTests.class)
class ArchitectureTest {

    @ArchTest
    static final ArchRule dependsOnlyOnTheJdk = classes()
            .should().onlyDependOnClassesThat().resideInAnyPackage("java..", "dev.glassvault.contracts..")
            .because("contracts has no dependencies: only the JDK and its own types")
            .allowEmptyShould(true);
}
